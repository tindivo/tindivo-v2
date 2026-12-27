package com.tindivo.customer.feature.orders

import androidx.datastore.core.DataStore
import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.customer.feature.deleteaccount.FlakyDataStore
import com.tindivo.customer.push.MemoryDataStore
import kotlinx.coroutines.ExperimentalCoroutinesApi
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
 * mismo [disk] es volver a abrir el pedido. Se retira solo con lo que diga el servidor. El pago opcional, en
 * [PrepayOptionalDoubtTest]; el registro perdido, en [ProofDoubtsLostTest].
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayDoubtOnDiskTest : PrepayHarness() {
    private val memory = MemoryDataStore(ProofDoubtsSnapshot())
    private val disk = FlakyDataStore(memory)
    private val awaiting = PaymentTurn("awaiting_payment", 0)
    private val doubt = proofDoubt(attempt = 0)

    private fun <T> offline(): ApiResult<T> = ApiResult.Failure(AppError.Network(IOException("sin red")))

    /** Abre el pedido: el detalle dice que espera el pago, con plazo, y se pide `prepay-info`. */
    private fun TestScope.open(setUp: Env.() -> Unit = {}): Env {
        val env = Env(this, doubts = ProofDoubts(disk)).apply(setUp)
        env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), awaiting)
        env.viewModel.load()
        runCurrent()
        return env
    }

    /** DataStore lee antes de escribir: con el disco roto fallan las dos cosas. */
    private fun failDisk(failing: Boolean) {
        disk.failReads = failing
        disk.failWrites = failing
    }

    /** Ningún estado publicado enseñó los datos para pagar sin avisar de la duda. */
    private fun assertNeverPayable(env: Env) =
        assertTrue(
            env.seen.none {
                it.info is PrepayInfoState.Ready &&
                    !it.inDoubt
            },
        )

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
            for (status in listOf("preparing", "delivered", "cancelled")) {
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
    fun `el detalle con una captura en revision no la retira - no dice de que aparato es`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
            val env = Env(this, doubts = ProofDoubts(disk))
            runCurrent()

            env.viewModel.onPaymentWait(null, PaymentTurn("validando", 1))
            runCurrent()

            assertEquals(listOf(doubt), memory.data.value.doubts)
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
    fun `sin poder leer el disco no se ensena como pagar, y volver a cargar lo lee otra vez`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
            failDisk(true)
            val env = open()

            // Los datos sí se piden: el servidor puede aclararlo, y quien ya pagó puede subir su captura.
            assertTrue(env.state.recordUnknown)
            assertTrue(env.state.showsProofPicker)
            assertNeverPayable(env)

            failDisk(false)
            env.viewModel.load()
            runCurrent()
            assertTrue(env.state.info is PrepayInfoState.Ready)
            assertTrue(env.state.proofUncertain)
            assertFalse(env.state.recordUnknown)
        }

    @Test
    fun `sin poder leer el disco, el servidor puede aclarar en que quedo el pedido`() =
        runTest(dispatcher) {
            failDisk(true)
            val received = prepayInfo(status = "validando", canUploadProof = false)

            val env = open { gateway.infoResult = ApiResult.Success(received) }

            assertEquals(SendState.Sent, env.state.send)
            assertFalse(env.state.recordUnknown)
        }

    @Test
    fun `con el disco fallando, decir que no se pago no alcanza, y una duda que si consta manda`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
            failDisk(true)
            val env = open()
            env.viewModel.onNotPaidYet()
            runCurrent()
            assertTrue(env.state.recordUnknown)
            assertTrue(env.state.recordBlocked)
            assertNeverPayable(env)

            // El disco vuelve justo antes de que la persona conteste otra vez: ahí consta la captura.
            failDisk(false)
            env.viewModel.onNotPaidYet()
            runCurrent()
            assertTrue(env.state.proofUncertain)
            assertFalse(env.state.recordBlocked)
            assertNeverPayable(env)
            assertEquals(listOf(doubt), memory.data.value.doubts)
        }

    @Test
    fun `si la cuenta cambia mientras se lee el disco no se pide nada con la de antes`() =
        runTest(dispatcher) {
            var switchAccount: () -> Unit = {}
            val slow =
                object : DataStore<ProofDoubtsSnapshot> by disk {
                    override suspend fun updateData(
                        transform: suspend (t: ProofDoubtsSnapshot) -> ProofDoubtsSnapshot,
                    ) = disk.updateData(transform).also { switchAccount() }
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
    fun `C1D-003 si falla la escritura no se confirma, y al reabrir tampoco se manda pagar`() =
        runTest(dispatcher) {
            val env = open()
            disk.failWrites = true
            sendLosingTheAnswer(env)

            // Sin constancia no salió ninguna confirmación: no hay respuesta que perder.
            assertEquals(emptyList<String>(), env.gateway.confirmedPaths)
            assertEquals(SendState.Failed(SendProblem.NotSaved), env.state.send)
            assertEquals(PHOTO_A, env.state.photo)
            assertTrue(env.state.recordUnknown)
            assertTrue(env.state.canSend)

            // Muere el proceso y se reabre, con el plazo vigente y sin captura registrada en el servidor.
            val reopened = open()
            assertTrue(reopened.state.recordUnknown)
            assertNeverPayable(reopened)
        }

    @Test
    fun `cuando el disco vuelve a guardar, el reintento confirma lo ya subido`() =
        runTest(dispatcher) {
            val env = open()
            env.viewModel.onPhotoPicked(PHOTO_A)
            disk.failWrites = true
            env.viewModel.send()
            runCurrent()

            disk.failWrites = false
            env.viewModel.send()
            runCurrent()

            assertEquals(SendState.Sent, env.state.send)
            assertFalse(env.state.inDoubt)
            assertEquals(1, env.gateway.uploaded.size)
            assertEquals(1, env.gateway.confirmedPaths.size)
        }

    @Test
    fun `sin poder guardar tampoco se confirma un reenvio de una captura incierta, y la duda sigue`() =
        runTest(dispatcher) {
            sendLosingTheAnswer(open())
            val env = open()
            disk.failWrites = true
            env.viewModel.onPhotoPicked(PHOTO_B)
            env.viewModel.send()
            runCurrent()

            assertEquals(emptyList<String>(), env.gateway.confirmedPaths)
            assertTrue(env.state.proofUncertain)
            assertEquals(listOf(doubt), memory.data.value.doubts)
        }

    @Test
    fun `un 408 al confirmar no dice nada de la captura - queda la duda`() =
        runTest(dispatcher) {
            val env = open()
            env.viewModel.onPhotoPicked(PHOTO_A)
            env.gateway.confirmResults += ApiResult.Failure(AppError.Known(ApiErrorCode.InternalError, 408, null))
            env.viewModel.send()
            runCurrent()

            assertTrue(env.state.proofUncertain)
            assertEquals(listOf(doubt), memory.data.value.doubts)
        }

    @Test
    fun `un reenvio con un 409 retira la oferta, pero la duda sigue anotada hasta que se relea`() =
        runTest(dispatcher) {
            sendLosingTheAnswer(open())
            val env = open()
            env.viewModel.onPhotoPicked(PHOTO_B)
            env.gateway.confirmResults +=
                ApiResult.Failure(AppError.Known(ApiErrorCode.InvalidStateTransition, 409, "Ya no espera el pago"))
            env.viewModel.send()
            runCurrent()
            assertEquals(PrepayInfoState.NotAwaiting, env.state.info)
            assertEquals(listOf(doubt), memory.data.value.doubts)

            // La oferta vuelve en el mismo intento: no consta qué pasó con la primera.
            env.viewModel.load()
            runCurrent()
            assertTrue(env.state.info is PrepayInfoState.Ready)
            assertTrue(env.state.proofUncertain)
        }

    @Test
    fun `si el detalle ya sabe de otro intento, la duda se compara con ese`() =
        runTest(dispatcher) {
            val env = open()
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), awaiting.copy(proofAttempts = 1))
            env.gateway.infoResult = ApiResult.Success(prepayInfo(proofAttempt = 1, paymentProofStatus = "rejected"))
            env.viewModel.onPhotoPicked(PHOTO_A)
            env.gateway.confirmResults += offline()
            env.viewModel.send()
            runCurrent()

            assertTrue(env.state.proofUncertain)
            assertEquals(listOf(doubt.copy(attempt = 1)), memory.data.value.doubts)
        }

    @Test
    fun `un reenvio rechazado no la retira - la retira que conste otro intento`() =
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

            // Relee y sigue en el mismo intento: el «no» fue a la segunda foto; de la primera no consta nada.
            env.viewModel.load()
            runCurrent()
            assertTrue(env.state.proofUncertain)
            assertEquals(listOf(doubt), memory.data.value.doubts)

            env.gateway.infoResult = ApiResult.Success(prepayInfo(proofAttempt = 1, paymentProofStatus = "rejected"))
            env.viewModel.load()
            runCurrent()
            assertFalse(env.state.proofUncertain)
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

            ProofDoubts(disk).settle(PREPAY_ACCOUNT, ORDER_ID) { true }
            assertEquals(others, memory.data.value.doubts)
        }

    @Test
    fun `con la sesion ya cerrada no se anota nada`() =
        runTest(dispatcher) {
            assertFalse(ProofDoubts(disk).remember(doubt) { false })

            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
        }

    @Test
    fun `en el archivo solo van la cuenta, el pedido, el intento, la huella, si se perdio y si se quiso mandar una`() =
        runTest(dispatcher) {
            val file = ByteArrayOutputStream()
            val settled = listOf(SettledOrder(PREPAY_ACCOUNT, "otro"))
            val unsaved = listOf(UnsavedOrder(PREPAY_ACCOUNT, "tercero", attempt = 1))
            val snapshot = ProofDoubtsSnapshot(1, listOf(doubt), lost = true, settled, checks = 2, unsaved)

            ProofDoubtsSerializer.writeTo(snapshot, file)

            assertEquals(
                """{"version":1,"doubts":[{"accountId":"$PREPAY_ACCOUNT","orderId":"$ORDER_ID","attempt":0,""" +
                    """"print":"${doubt.print}"}],""" +
                    """"lost":true,"settled":[{"accountId":"$PREPAY_ACCOUNT","orderId":"otro"}],"checks":2,""" +
                    """"unsaved":[{"accountId":"$PREPAY_ACCOUNT","orderId":"tercero","attempt":1}]}""",
                file.toString(Charsets.UTF_8.name()),
            )
            assertEquals(snapshot, ProofDoubtsSerializer.readFrom(file.toByteArray().inputStream()))
        }
}
