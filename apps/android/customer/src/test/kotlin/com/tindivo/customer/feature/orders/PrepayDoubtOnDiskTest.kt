package com.tindivo.customer.feature.orders

import androidx.datastore.core.DataStore
import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.customer.feature.deleteaccount.FlakyDataStore
import com.tindivo.customer.push.MemoryDataStore
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.IOException

/**
 * C1D-003: que no se sepa si llegó la captura sobrevive a cerrar la pantalla y a que muera la app. Cada [Env] nuevo sobre el
 * mismo [disk] es volver a abrir el pedido. Se retira solo con lo que diga el servidor.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayDoubtOnDiskTest : PrepayHarness() {
    private val memory = MemoryDataStore(ProofDoubtsSnapshot())
    private val disk = FlakyDataStore(memory)
    private val awaiting = PaymentTurn("awaiting_payment", 0)
    private val doubt = ProofDoubt(PREPAY_ACCOUNT, ORDER_ID.toString(), attempt = 0)

    private fun <T> offline(): ApiResult<T> = ApiResult.Failure(AppError.Network(IOException("sin red")))

    /** Abre el pedido: el detalle dice que espera el pago, con plazo, y se pide `prepay-info`. */
    private fun TestScope.open(setUp: Env.() -> Unit = {}): Env {
        val env = Env(this, doubts = ProofDoubts(disk)).apply(setUp)
        env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), awaiting)
        env.viewModel.load()
        runCurrent()
        return env
    }

    private fun TestScope.sendLosingTheAnswer(env: Env) {
        env.viewModel.onPhotoPicked(PHOTO_A)
        env.gateway.confirmResults += offline()
        env.gateway.infoQueue += offline()
        env.viewModel.send()
        runCurrent()
    }

    @Test
    fun `al reabrir sigue sin saberse y se puede elegir la captura otra vez`() =
        runTest(dispatcher) {
            sendLosingTheAnswer(open())
            assertEquals(listOf(doubt), memory.data.value.doubts)

            val reopened = open()

            assertTrue(reopened.state.proofUncertain)
            assertNull(reopened.state.photo)
            assertTrue(reopened.state.showsProofPicker)
            // Los datos para pagar nunca se publicaron antes que la duda.
            assertTrue(reopened.seen.none { it.info is PrepayInfoState.Ready && !it.proofUncertain })

            reopened.viewModel.onPhotoPicked(PHOTO_B)
            reopened.viewModel.send()
            runCurrent()
            assertEquals(SendState.Sent, reopened.state.send)
            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
        }

    @Test
    fun `cerrar con la confirmacion todavia en camino tambien deja la duda`() =
        runTest(dispatcher) {
            val env = open()
            env.viewModel.onPhotoPicked(PHOTO_A)
            env.gates.hold("confirm")
            env.viewModel.send()
            runCurrent()
            assertEquals(1, env.gateway.confirmedPaths.size)

            assertTrue(open().state.proofUncertain)
        }

    @Test
    fun `lo que diga prepay-info al reabrir la retira - recibida, rechazada, confirmada o pedido terminado`() =
        runTest(dispatcher) {
            val answers =
                mapOf(
                    "recibida" to prepayInfo(status = "validando", canUploadProof = false),
                    "rechazada" to prepayInfo(proofAttempt = 1, paymentProofStatus = "rejected"),
                    "confirmada" to prepayInfo(paymentVerifiedAt = "2026-11-10T15:00:00Z"),
                    "terminado" to prepayInfo(status = "cancelled", canUploadProof = false),
                )
            for ((label, info) in answers) {
                memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))

                val env = open { gateway.infoResult = ApiResult.Success(info) }

                assertFalse(label, env.state.proofUncertain)
                assertEquals(label, emptyList<ProofDoubt>(), memory.data.value.doubts)
            }
        }

    @Test
    fun `con el pago confirmado en prepay-info no vuelve la oferta de pagar`() =
        runTest(dispatcher) {
            val verified = prepayInfo(paymentVerifiedAt = "2026-11-10T15:00:00Z")

            val env = open { gateway.infoResult = ApiResult.Success(verified) }

            assertEquals(PrepayInfoState.NotAwaiting, env.state.info)
        }

    @Test
    fun `el detalle en otro estado la retira aunque ya no se pida prepay-info`() =
        runTest(dispatcher) {
            for (status in listOf("validando", "preparing", "delivered", "cancelled")) {
                memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
                val env = Env(this, doubts = ProofDoubts(disk))
                runCurrent()

                env.viewModel.onPaymentWait(null, PaymentTurn(status, 1))
                runCurrent()

                assertEquals(status, emptyList<ProofDoubt>(), memory.data.value.doubts)
                assertEquals(0, env.gateway.count("info"))
            }
        }

    @Test
    fun `un envio que el servidor contesta no deja duda`() =
        runTest(dispatcher) {
            val rejected = ApiResult.Failure(AppError.Known(ApiErrorCode.ValidationError, 422, "No se pudo leer"))
            val conflict = ApiResult.Failure(AppError.Known(ApiErrorCode.InvalidStateTransition, 409, "Ya no"))
            val expired = ApiResult.Failure(AppError.Known(ApiErrorCode.Unauthorized, 401, null))
            for (answer in listOf(ApiResult.Success(Unit), rejected, conflict, expired)) {
                val env = open()
                env.viewModel.onPhotoPicked(PHOTO_A)
                env.gateway.confirmResults += answer
                env.gates.hold("confirm")
                env.viewModel.send()
                runCurrent()
                assertEquals("antes de confirmar: $answer", listOf(doubt), memory.data.value.doubts)

                env.gates.release("confirm")
                runCurrent()

                assertEquals("$answer", emptyList<ProofDoubt>(), memory.data.value.doubts)
            }
        }

    @Test
    fun `un reenvio que ni llega a confirmar no borra la duda de antes`() =
        runTest(dispatcher) {
            sendLosingTheAnswer(open())
            val reopened = open()
            reopened.viewModel.onPhotoPicked(PHOTO_B)
            reopened.gateway.slotResults += ApiResult.Failure(AppError.Unknown(null, "HTTP 500", status = 500))

            reopened.viewModel.send()
            runCurrent()

            assertTrue(reopened.state.proofUncertain)
            assertEquals(listOf(doubt), memory.data.value.doubts)
        }

    @Test
    fun `la duda guarda el intento de antes de enviar`() =
        runTest(dispatcher) {
            val second = ApiResult.Success(prepayInfo(proofAttempt = 1, paymentProofStatus = "rejected"))
            sendLosingTheAnswer(open { gateway.infoResult = second })

            // Sigue en el mismo intento: no consta que la rechazaran.
            assertTrue(open { gateway.infoResult = second }.state.proofUncertain)
            assertEquals(listOf(doubt.copy(attempt = 1)), memory.data.value.doubts)
        }

    @Test
    fun `sin poder leer el disco no se ensena como pagar, y Reintentar lo vuelve a leer`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
            disk.failReads = true
            val env = open()

            assertTrue(env.state.info is PrepayInfoState.Failed)
            assertEquals(0, env.gateway.count("info"))

            disk.failReads = false
            env.viewModel.load()
            runCurrent()
            assertTrue(env.state.info is PrepayInfoState.Ready)
            assertTrue(env.state.proofUncertain)
        }

    @Test
    fun `si la cuenta cambia mientras se lee el disco no se pide nada con la de antes`() =
        runTest(dispatcher) {
            var switchAccount: () -> Unit = {}
            val slow =
                object : DataStore<ProofDoubtsSnapshot> by disk {
                    override val data = disk.data.onEach { switchAccount() }
                }
            val env = Env(this, doubts = ProofDoubts(slow))
            runCurrent()
            switchAccount = { env.store.switchTo("otra") }

            env.viewModel.load()
            runCurrent()

            assertEquals(0, env.gateway.count("info"))
            assertEquals(PrepayUiState(), env.state)
        }

    @Test
    fun `sin poder escribir en el disco la captura se envia igual`() =
        runTest(dispatcher) {
            disk.failWrites = true
            val env = open()
            env.viewModel.onPhotoPicked(PHOTO_A)
            env.viewModel.send()
            runCurrent()
            assertEquals(SendState.Sent, env.state.send)

            val other = open()
            sendLosingTheAnswer(other)
            assertTrue(other.state.proofUncertain)
        }

    @Test
    fun `el pago opcional no deja nada en disco`() =
        runTest(dispatcher) {
            val env = open { gateway.infoResult = ApiResult.Success(prepayInfo(proofOptional = true)) }

            sendLosingTheAnswer(env)

            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
            // Termina el ViewModel: su sondeo no debe seguir avanzando el tiempo virtual.
            env.store.signOutLocally(PREPAY_ACCOUNT)
            runCurrent()
        }

    @Test
    fun `un reenvio rechazado no la retira hasta que la relectura diga en que quedo`() =
        runTest(dispatcher) {
            sendLosingTheAnswer(open())
            val env = open()
            env.viewModel.onPhotoPicked(PHOTO_B)
            env.gateway.confirmResults +=
                ApiResult.Failure(AppError.Known(ApiErrorCode.Forbidden, 403, "Ruta de comprobante inválida"))
            env.gateway.infoQueue += offline()
            env.viewModel.send()
            runCurrent()
            assertEquals(listOf(doubt), memory.data.value.doubts)

            env.viewModel.load()
            runCurrent()
            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
        }

    @Test
    fun `la de otro pedido o de otra cuenta no se mezcla`() =
        runTest(dispatcher) {
            val others = listOf(doubt.copy(accountId = "otra"), doubt.copy(orderId = "otro-pedido"))
            memory.data.value = ProofDoubtsSnapshot(doubts = others)

            val env = open()
            assertFalse(env.state.proofUncertain)
            sendLosingTheAnswer(env)
            assertEquals(others + doubt, memory.data.value.doubts)

            ProofDoubts(disk).forget(PREPAY_ACCOUNT, ORDER_ID)
            assertEquals(others, memory.data.value.doubts)
        }

    @Test
    fun `con la sesion ya cerrada no se anota nada`() =
        runTest(dispatcher) {
            ProofDoubts(disk).remember(doubt) { false }

            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
        }

    @Test
    fun `en el archivo solo van la cuenta, el pedido y el intento`() =
        runTest(dispatcher) {
            val file = ByteArrayOutputStream()
            val snapshot = ProofDoubtsSnapshot(doubts = listOf(doubt))

            ProofDoubtsSerializer.writeTo(snapshot, file)

            assertEquals(
                """{"version":1,"doubts":[{"accountId":"$PREPAY_ACCOUNT","orderId":"$ORDER_ID","attempt":0}]}""",
                file.toString(Charsets.UTF_8.name()),
            )
            assertEquals(snapshot, ProofDoubtsSerializer.readFrom(file.toByteArray().inputStream()))
        }
}
