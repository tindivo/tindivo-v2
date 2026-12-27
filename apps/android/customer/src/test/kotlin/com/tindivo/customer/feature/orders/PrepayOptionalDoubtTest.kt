package com.tindivo.customer.feature.orders

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.generated.model.GetPrepayInfo200ResponseData
import com.tindivo.customer.feature.deleteaccount.FlakyDataStore
import com.tindivo.customer.push.MemoryDataStore
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/**
 * C1D-003 en el pago opcional: la duda también vive en disco, y ni el tiempo ni reabrir la levantan. Cada [Env] nuevo sobre
 * el mismo [disk] es volver a abrir el pedido.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayOptionalDoubtTest : PrepayHarness() {
    private val memory = MemoryDataStore(ProofDoubtsSnapshot())
    private val disk = FlakyDataStore(memory)
    private val doubt = ProofDoubt(PREPAY_ACCOUNT, ORDER_ID.toString(), attempt = 0)
    private val opened = mutableListOf<Env>()

    private fun info(
        attempt: Int = 0,
        proof: String? = null,
        verifiedAt: String? = null,
        status: String = "preparing",
    ): ApiResult<GetPrepayInfo200ResponseData> =
        ApiResult.Success(
            prepayInfo(
                status = status,
                proofOptional = true,
                proofAttempt = attempt,
                paymentProofStatus = proof,
                paymentVerifiedAt = verifiedAt,
            ),
        )

    private fun turn(status: String) = PaymentTurn(status, 0, prepaid = false)

    /** Abre el pedido: el detalle dice que ya está en cocina y se pide `prepay-info`. */
    private fun TestScope.open(answer: ApiResult<GetPrepayInfo200ResponseData> = info()): Env {
        val env = Env(this, doubts = ProofDoubts(disk))
        opened += env
        env.gateway.infoResult = answer
        env.viewModel.onPaymentWait(null, turn("preparing"))
        env.viewModel.load()
        runCurrent()
        return env
    }

    private fun TestScope.sendLosingTheAnswer(env: Env) {
        env.viewModel.onPhotoPicked(PHOTO_A)
        env.gateway.confirmResults += ApiResult.Failure(AppError.Network(IOException("sin red")))
        env.viewModel.send()
        runCurrent()
    }

    private fun TestScope.passPolls(polls: Int) {
        advanceTimeBy(ORDER_POLL_MILLIS * polls)
        runCurrent()
    }

    /** Termina los ViewModel: sus sondeos no deben seguir avanzando el tiempo virtual. */
    private suspend fun TestScope.finish() {
        opened.forEach { it.store.signOutLocally(PREPAY_ACCOUNT) }
        runCurrent()
    }

    /** Ningún estado publicado enseñó los datos para pagar sin avisar de la duda. */
    private fun assertNeverPayable(env: Env) =
        assertTrue(
            env.seen.none { it.info is PrepayInfoState.Ready && !it.inDoubt && it.send !is SendState.Sent },
        )

    @Test
    fun `al cerrar y reabrir sigue la duda, por muchos sondeos que no la vean`() =
        runTest(dispatcher) {
            val env = open()
            sendLosingTheAnswer(env)
            passPolls(3)
            assertEquals(listOf(doubt), memory.data.value.doubts)
            env.store.signOutLocally(PREPAY_ACCOUNT)

            val reopened = open()
            passPolls(5)

            assertEquals(6, reopened.gateway.count("info"))
            assertTrue(reopened.state.proofUncertain)
            assertTrue(reopened.state.showsProofPicker)
            assertNeverPayable(reopened)
            assertEquals(listOf(doubt), memory.data.value.doubts)
            finish()
        }

    @Test
    fun `reabierto, la confirmacion que llega tarde la deja enviada y la quita del disco`() =
        runTest(dispatcher) {
            sendLosingTheAnswer(open())
            val reopened = open()
            passPolls(2)

            reopened.gateway.infoResult = info(attempt = 1, proof = "pending")
            passPolls(1)

            assertEquals(SendState.Sent, reopened.state.send)
            assertNeverPayable(reopened)
            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
            finish()
        }

    @Test
    fun `lo que diga prepay-info al reabrir la retira - recibida, rechazada, confirmada o pedido terminado`() =
        runTest(dispatcher) {
            val answers =
                mapOf(
                    "recibida" to info(attempt = 1, proof = "pending"),
                    "rechazada" to info(attempt = 1, proof = "rejected"),
                    "confirmada" to info(verifiedAt = "2026-11-10T15:00:00Z"),
                    "terminado" to info(status = "cancelled"),
                )
            for ((label, answer) in answers) {
                memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))

                val env = open(answer)

                assertFalse(label, env.state.inDoubt)
                assertEquals(label, emptyList<ProofDoubt>(), memory.data.value.doubts)
            }
            finish()
        }

    @Test
    fun `el detalle con el pedido en marcha no la retira, y con el pedido terminado si`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
            val env = open()
            for (status in listOf("waiting_driver", "heading_to_restaurant", "picked_up")) {
                env.viewModel.onPaymentWait(null, turn(status))
                runCurrent()
                assertEquals(status, listOf(doubt), memory.data.value.doubts)
                assertTrue(status, env.state.proofUncertain)
            }

            env.viewModel.onPaymentWait(null, turn("delivered"))
            runCurrent()
            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
            finish()
        }

    @Test
    fun `sin poder escribir en el disco no se confirma, y al reabrir no se ofrece pagar`() =
        runTest(dispatcher) {
            val env = open()
            disk.failWrites = true
            sendLosingTheAnswer(env)

            assertEquals(emptyList<String>(), env.gateway.confirmedPaths)
            assertEquals(SendState.Failed(SendProblem.NotSaved), env.state.send)

            passPolls(3)
            assertTrue(env.state.recordUnknown)
            assertEquals(PHOTO_A, env.state.photo)

            val reopened = open()
            passPolls(3)
            assertTrue(reopened.state.recordUnknown)
            assertNeverPayable(reopened)
            finish()
        }

    @Test
    fun `un envio que el servidor contesta no deja duda, y si lo nego sigue sin mandar pagar`() =
        runTest(dispatcher) {
            val rejected = ApiResult.Failure(AppError.Known(ApiErrorCode.ValidationError, 422, "No se pudo leer"))
            for (answer in listOf(ApiResult.Success(Unit), rejected)) {
                val env = open()
                env.viewModel.onPhotoPicked(PHOTO_A)
                env.gateway.confirmResults += answer
                env.viewModel.send()
                runCurrent()

                assertFalse("$answer", env.state.proofUncertain)
                assertEquals("$answer", answer == rejected, env.state.recordUnknown)
                assertEquals("$answer", emptyList<ProofDoubt>(), memory.data.value.doubts)
            }
            finish()
        }
}
