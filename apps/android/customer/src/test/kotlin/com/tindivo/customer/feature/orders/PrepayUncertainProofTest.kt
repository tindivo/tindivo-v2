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
 * hasta que el servidor diga algo que la resuelva: que la tiene, que la rechazó o que el pedido ya no espera el pago.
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
    fun `el reintento con un 409 retira la oferta y la duda`() =
        runTest(dispatcher) {
            val env = uncertain()
            env.gateway.confirmResults +=
                ApiResult.Failure(AppError.Known(ApiErrorCode.InvalidStateTransition, 409, "Ya no espera el pago"))

            env.viewModel.send()
            runCurrent()

            assertEquals(PrepayInfoState.NotAwaiting, env.state.info)
            assertFalse(env.state.proofUncertain)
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
