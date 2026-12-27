package com.tindivo.customer.feature.orders

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/**
 * C1D-003 (Codex, Ronda 1), en el ViewModel: la confirmación de una captura del prepago normal se pierde. Queda incierta
 * hasta que el servidor diga algo que la resuelva: que la tiene, que la rechazó, que está pagado o que el pedido terminó.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayUncertainProofTest : PrepayHarness() {
    private val awaiting = PaymentTurn("awaiting_payment", 0)

    private fun <T> offline(): ApiResult<T> = ApiResult.Failure(AppError.Network(IOException("sin red")))

    /** Una captura cuya confirmación se perdió, y la relectura de `prepay-info` también. */
    private fun TestScope.uncertain(): Env {
        val env = Env(this)
        env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), awaiting)
        env.viewModel.load()
        runCurrent()
        env.viewModel.onPhotoPicked(PHOTO_A)
        env.gateway.confirmResults += offline()
        env.gateway.infoQueue += offline()
        env.viewModel.send()
        runCurrent()
        return env
    }

    @Test
    fun `la respuesta perdida deja la captura incierta y la relectura fallida no lo cambia`() =
        runTest(dispatcher) {
            val env = uncertain()

            assertTrue(env.state.proofUncertain)
            assertFalse(env.state.reconciling)
            assertEquals(2, env.gateway.count("info"))
            assertEquals(PHOTO_A, env.state.photo)
            assertTrue(env.state.canSend)
        }

    @Test
    fun `la relectura que la da por registrada la deja enviada y pide el detalle`() =
        runTest(dispatcher) {
            val registered =
                listOf(
                    prepayInfo(status = "validando", canUploadProof = false),
                    prepayInfo(canUploadProof = false, paymentProofStatus = "pending"),
                )
            for (info in registered) {
                val env = readyToSend()
                env.gateway.confirmResults += offline()
                env.gateway.infoQueue += ApiResult.Success(info)

                env.viewModel.send()
                runCurrent()

                assertEquals(SendState.Sent, env.state.send)
                assertFalse(env.state.proofUncertain)
                assertEquals(1, env.state.refreshRequests)
            }
        }

    @Test
    fun `que siga esperando el pago no prueba que la captura no llego`() =
        runTest(dispatcher) {
            val env = readyToSend()
            env.gateway.confirmResults += offline()

            env.viewModel.send()
            runCurrent()

            assertTrue(env.state.proofUncertain)
            assertEquals(PHOTO_A, env.state.photo)
        }

    @Test
    fun `volver a pedir los datos no levanta la duda, y si dicen que llego queda enviada`() =
        runTest(dispatcher) {
            val env = uncertain()

            env.viewModel.load()
            runCurrent()
            assertTrue(env.state.proofUncertain)
            assertEquals(PHOTO_A, env.state.photo)

            env.gateway.infoResult = ApiResult.Success(prepayInfo(status = "validando", canUploadProof = false))
            env.viewModel.load()
            runCurrent()
            assertFalse(env.state.proofUncertain)
            assertEquals(SendState.Sent, env.state.send)
        }

    @Test
    fun `el detalle en revision la da por enviada`() =
        runTest(dispatcher) {
            val env = uncertain()

            env.viewModel.onPaymentWait(null, PaymentTurn("validando", 1))
            runCurrent()

            assertFalse(env.state.proofUncertain)
            assertEquals(SendState.Sent, env.state.send)
        }

    @Test
    fun `el detalle con otro intento dice que la rechazaron - se empieza de cero`() =
        runTest(dispatcher) {
            val env = uncertain()
            env.gateway.infoResult = ApiResult.Success(prepayInfo(proofAttempt = 1, paymentProofStatus = "rejected"))

            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), PaymentTurn("awaiting_payment", 1))
            env.viewModel.load()
            runCurrent()

            assertFalse(env.state.proofUncertain)
            assertNull(env.state.photo)
            assertEquals(SendState.Idle, env.state.send)
            assertTrue((env.state.info as PrepayInfoState.Ready).details.lastTry)
        }

    @Test
    fun `la relectura con otro intento gastado tambien lo dice`() =
        runTest(dispatcher) {
            val env = readyToSend()
            env.gateway.confirmResults += offline()
            env.gateway.infoQueue +=
                ApiResult.Success(prepayInfo(proofAttempt = 1, paymentProofStatus = "rejected"))

            env.viewModel.send()
            runCurrent()

            assertFalse(env.state.proofUncertain)
            assertNull(env.state.photo)
            assertEquals(SendState.Idle, env.state.send)
            assertEquals(1, env.state.refreshRequests)
        }

    @Test
    fun `un detalle repetido del mismo intento no levanta la duda`() =
        runTest(dispatcher) {
            val env = uncertain()

            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 500), awaiting)
            env.viewModel.onPaymentWait(null, awaiting)
            runCurrent()

            assertTrue(env.state.proofUncertain)
        }

    @Test
    fun `el reintento que el servidor recibe la levanta sin subir otra vez`() =
        runTest(dispatcher) {
            val env = uncertain()

            env.viewModel.send()
            runCurrent()

            assertEquals(SendState.Sent, env.state.send)
            assertFalse(env.state.proofUncertain)
            assertEquals(1, env.gateway.uploaded.size)
            val confirmed = env.gateway.confirmedPaths
            assertEquals(2, confirmed.size)
            assertEquals(1, confirmed.toSet().size)
        }

    @Test
    fun `el reintento con un 409 retira la oferta, y la duda sigue hasta que el detalle diga en que quedo`() =
        runTest(dispatcher) {
            val env = uncertain()
            env.gateway.confirmResults +=
                ApiResult.Failure(AppError.Known(ApiErrorCode.InvalidStateTransition, 409, "Ya no espera el pago"))

            env.viewModel.send()
            runCurrent()

            assertEquals(PrepayInfoState.NotAwaiting, env.state.info)
            assertTrue(env.state.proofUncertain)
            assertEquals(1, env.state.refreshRequests)

            env.viewModel.onPaymentWait(null, PaymentTurn("validando", 1))
            runCurrent()
            assertFalse(env.state.proofUncertain)
            assertEquals(SendState.Sent, env.state.send)
        }

    // --- I-1 y M-2: el servidor registró la captura 1, el negocio la rechazó y el teléfono todavía no lo sabe. ---

    private val refusal: ApiResult<Unit> =
        ApiResult.Failure(AppError.Known(ApiErrorCode.Forbidden, 403, "Ruta de comprobante inválida"))
    private val rejectedOnce = ApiResult.Success(prepayInfo(proofAttempt = 1, paymentProofStatus = "rejected"))
    private val secondTurn = PaymentTurn("awaiting_payment", 1)

    /** Se empieza el último intento de cero: la captura rechazada no se puede reenviar sin elegir otra. */
    private fun assertStartsOver(env: Env) {
        assertFalse(env.state.proofUncertain)
        assertNull(env.state.photo)
        assertFalse(env.state.canSend)
        assertEquals(SendState.Idle, env.state.send)
        assertTrue((env.state.info as PrepayInfoState.Ready).details.lastTry)
    }

    @Test
    fun `I-1 el reenvio rechazado con un 403 relee, ve que rechazaron la captura y pide otra`() =
        runTest(dispatcher) {
            val env = uncertain()
            env.gateway.confirmResults += refusal
            env.gateway.infoResult = rejectedOnce

            env.viewModel.send()
            runCurrent()

            assertStartsOver(env)
            env.viewModel.send()
            runCurrent()
            assertEquals("la foto rechazada no se sube otra vez", 1, env.gateway.uploaded.size)
        }

    @Test
    fun `I-1 el rechazo que llega durante el reenvio no se pierde`() =
        runTest(dispatcher) {
            val env = uncertain()
            env.gateway.confirmResults += refusal
            env.gateway.infoResult = rejectedOnce
            env.gates.hold("confirm")
            env.viewModel.send()
            runCurrent()

            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), secondTurn)
            env.viewModel.load()
            runCurrent()
            env.gates.release("confirm")
            runCurrent()

            assertStartsOver(env)
            assertEquals(1, env.gateway.uploaded.size)
        }

    @Test
    fun `I-1 si el rechazo llega mientras se sube, la foto rechazada no se confirma`() =
        runTest(dispatcher) {
            for (step in listOf("uploadSlot", "upload")) {
                val env = uncertain()
                // Otra elección de la misma foto: se sube de nuevo, como intento nuevo.
                env.viewModel.onPhotoPicked(PHOTO_A)
                env.gateway.infoResult = rejectedOnce
                env.gates.hold(step)
                env.viewModel.send()
                runCurrent()

                env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), secondTurn)
                env.viewModel.load()
                runCurrent()
                env.gates.release(step)
                runCurrent()

                assertEquals(step, 1, env.gateway.confirmedPaths.size)
                assertStartsOver(env)
            }
        }

    @Test
    fun `I-1 aceptada y rechazada antes de que conteste, no se queda en enviada`() =
        runTest(dispatcher) {
            val env = Env(this)
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), awaiting)
            env.viewModel.load()
            runCurrent()
            env.viewModel.onPhotoPicked(PHOTO_A)
            env.gates.hold("confirm")
            env.viewModel.send()
            runCurrent()
            env.gateway.infoResult = rejectedOnce

            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), secondTurn)
            env.viewModel.load()
            env.gates.release("confirm")
            runCurrent()

            assertStartsOver(env)
        }

    @Test
    fun `M-2 si tras el rechazo sigue el mismo intento, queda el motivo, se puede mandar otra y no se manda pagar`() =
        runTest(dispatcher) {
            val env = uncertain()
            env.gateway.confirmResults += refusal

            env.viewModel.send()
            runCurrent()

            // El «no» al reenvío no prueba que la primera no llegara; la pantalla dice que no se aceptó, no que no se sabe.
            assertTrue(env.state.proofUncertain)
            assertTrue(env.state.resendRefused)
            assertEquals(
                SendState.Failed(SendProblem.Rejected("Ruta de comprobante inválida")),
                env.state.send,
            )
            assertTrue(env.state.info is PrepayInfoState.Ready)
            assertTrue(env.state.showsProofPicker)
        }

    @Test
    fun `I-1 rechazado y sin poder releer no se ofrece reenviar hasta saber en que quedo`() =
        runTest(dispatcher) {
            val env = uncertain()
            env.gateway.confirmResults += refusal
            env.gateway.infoQueue += offline()

            env.viewModel.send()
            runCurrent()

            assertTrue(env.state.info is PrepayInfoState.Failed)
            assertFalse(env.state.showsProofPicker)
            assertFalse(env.state.canSend)

            env.gateway.infoResult = rejectedOnce
            env.viewModel.load()
            runCurrent()
            assertStartsOver(env)
        }

    @Test
    fun `un 429 al reenviar no es una respuesta sobre la captura - la duda sigue`() =
        runTest(dispatcher) {
            val env = uncertain()
            env.gateway.confirmResults +=
                ApiResult.Failure(AppError.Known(ApiErrorCode.RateLimited, 429, "Espera un momento"))

            env.viewModel.send()
            runCurrent()

            assertTrue(env.state.proofUncertain)
        }

    @Test
    fun `N-1 tras un 429 o un 408 se reenvia la misma ruta - la foto rechazada no gasta el ultimo intento`() =
        runTest(dispatcher) {
            for (status in listOf(429, 408)) {
                val env = uncertain()
                env.gateway.confirmResults +=
                    ApiResult.Failure(AppError.Known(ApiErrorCode.RateLimited, status, "Espera un momento"))
                env.viewModel.send()
                runCurrent()

                // El negocio la rechaza y la persona reenvía antes de que el sondeo lo diga.
                env.gateway.confirmResults += refusal
                env.gateway.infoResult = rejectedOnce
                env.viewModel.send()
                runCurrent()

                assertEquals("$status", 1, env.gateway.uploaded.size)
                assertEquals(
                    "$status",
                    1,
                    env.gateway.confirmedPaths
                        .distinct()
                        .size,
                )
                assertStartsOver(env)
            }
        }

    @Test
    fun `elegir otra captura no levanta la duda`() =
        runTest(dispatcher) {
            val env = uncertain()

            env.viewModel.onPhotoPicked(PHOTO_B)

            assertTrue(env.state.proofUncertain)
            assertEquals(PHOTO_B, env.state.photo)
        }

    @Test
    fun `la relectura que ya no espera el pago ni tiene la captura retira la oferta y pide el detalle`() =
        runTest(dispatcher) {
            val env = readyToSend()
            env.gateway.confirmResults += offline()
            env.gateway.infoQueue += ApiResult.Success(prepayInfo(status = "cancelled", canUploadProof = false))

            env.viewModel.send()
            runCurrent()

            assertEquals(PrepayInfoState.NotAwaiting, env.state.info)
            assertFalse(env.state.proofUncertain)
            assertEquals(1, env.state.refreshRequests)
        }
}
