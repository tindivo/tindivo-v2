package com.tindivo.customer.feature.orders

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * C1-007 (Codex): un plazo de pago vencido no se deshace con un detalle que siga en `awaiting_payment` sin plazo o con
 * uno de otro tipo. Solo lo levanta un plazo nuevo y vigente, u otro estado del pedido.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayExpiredStaysTest : PrepayHarness() {
    /** La sección cargada con un minuto de plazo que ya venció a la vista. */
    private fun TestScope.expired(): Env {
        val env = Env(this)
        env.viewModel.load()
        env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 60))
        runCurrent()
        advanceTimeBy(60_000)
        runCurrent()
        assertTrue(env.state.expiredUnpaid)
        return env
    }

    private fun assertStillExpired(env: Env) {
        assertEquals(PrepayCountdown.Expired, env.state.countdown)
        assertTrue(env.state.expiredUnpaid)
        assertFalse(env.state.showsProofPicker)
    }

    @Test
    fun `vencido, un detalle sin plazo o con otro tipo de plazo no vuelve a mandar pagar`() =
        runTest {
            val env = expired()
            val shown = env.seen.size
            val others = listOf(null, CurrentWait(WaitKind.ProofReview, 10, 600, env.nanos.nanos()), null)
            for (wait in others) {
                env.viewModel.onPaymentWait(wait)
                runCurrent()
                assertStillExpired(env)
            }
            // Ni siquiera un instante: ningún estado publicado después dejó de estar vencido.
            assertTrue(env.seen.drop(shown).all { it.countdown == PrepayCountdown.Expired })
        }

    @Test
    fun `vencido, volver a pedir los datos de pago tras un detalle sin plazo tampoco lo deshace`() =
        runTest {
            val env = expired()
            env.viewModel.onPaymentWait(null)
            env.viewModel.load()
            runCurrent()

            assertTrue(env.state.info is PrepayInfoState.Ready)
            assertStillExpired(env)
        }

    @Test
    fun `vencido con el aparato dormido, el detalle sin plazo que llega al despertar no lo deshace`() =
        runTest {
            val env = Env(this)
            env.viewModel.load()
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 60))
            runCurrent()

            // Ninguna espera despertó: lo publicado todavía dice «1 min».
            env.nanos.sleep(61_000)
            env.viewModel.onPaymentWait(null)
            runCurrent()

            assertStillExpired(env)
        }

    @Test
    fun `si el servidor retira la oferta con el plazo vencido y luego dice que espera el pago, sigue vencido`() =
        runTest {
            val env = Env(this)
            env.gateway.confirmResults +=
                ApiResult.Failure(AppError.Known(ApiErrorCode.InvalidStateTransition, 409, "Ya no espera el pago"))
            env.viewModel.load()
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 60))
            runCurrent()
            env.viewModel.onPhotoPicked(PHOTO_A)
            env.gates.hold("confirm")
            env.viewModel.send()
            runCurrent()
            advanceTimeBy(60_000)
            runCurrent()
            env.gates.release("confirm")
            runCurrent()
            assertEquals(PrepayInfoState.NotAwaiting, env.state.info)

            env.viewModel.onPaymentWait(null)
            env.viewModel.load()
            runCurrent()

            assertTrue(env.state.info is PrepayInfoState.Ready)
            assertStillExpired(env)
        }

    @Test
    fun `un plazo nuevo y vigente reabre el pago`() =
        runTest {
            val env = expired()
            env.viewModel.onPaymentWait(null)
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 300))
            runCurrent()

            assertEquals(PrepayCountdown.Remaining(5), env.state.countdown)
            assertFalse(env.state.expiredUnpaid)
            assertTrue(env.state.showsProofPicker)
        }

    @Test
    fun `si el pedido cambia de estado o de intento, lo vencido antes ya no cuenta`() =
        runTest {
            val first = PaymentTurn("awaiting_payment", 0)
            for (next in listOf(PaymentTurn("awaiting_payment", 1), PaymentTurn("validando", 0))) {
                val env = Env(this)
                env.viewModel.load()
                env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 0), first)
                env.viewModel.onPaymentWait(null, first)
                runCurrent()
                assertStillExpired(env)

                env.viewModel.onPaymentWait(null, next)
                runCurrent()

                assertNull("$next", env.state.countdown)
                assertFalse("$next", env.state.expiredUnpaid)
            }
        }

    @Test
    fun `sin un plazo que haya vencido no se inventa un vencimiento`() =
        runTest {
            val env = Env(this)
            env.viewModel.load()
            env.viewModel.onPaymentWait(null)
            runCurrent()
            assertNull(env.state.countdown)

            // Uno que aún corría cuando el detalle dejó de traerlo tampoco cuenta después.
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 60))
            runCurrent()
            env.viewModel.onPaymentWait(null)
            advanceTimeBy(120_000)
            runCurrent()

            assertNull(env.state.countdown)
            assertTrue(env.state.showsProofPicker)
            assertTrue(env.state.deadlineUnknown)
        }
}
