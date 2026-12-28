package com.tindivo.customer.feature.orders

import com.tindivo.core.network.ApiResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * C1-002: en `awaiting_payment` la cuenta y la caducidad del pago salen de `currentWait` (kind `payment`) del detalle,
 * con reloj monótono, y se refrescan con cada lectura del detalle. Nunca de `awaitingPaymentAt` (que es
 * `orders.updated_at`) más unos minutos recordados, ni de la hora del aparato: el ViewModel ya no la lee.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayPaymentWaitTest : PrepayHarness() {
    @Test
    fun `C1-002 sin plazo de pago del detalle no hay cuenta atras aunque haya hora y minutos de antes`() =
        runTest {
            val env = Env(this)
            env.gateway.infoResult = ApiResult.Success(prepayInfo(awaitingPaymentAt = NOW.minusSeconds(60).toString()))

            env.viewModel.load()
            runCurrent()

            assertNull(env.state.countdown)
        }

    @Test
    fun `C1-002 la cuenta sigue al plazo de pago del detalle y se refresca con cada lectura`() =
        runTest {
            val env = Env(this)
            env.viewModel.load()
            runCurrent()

            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600))
            runCurrent()
            assertEquals(PrepayCountdown.Remaining(10), env.state.countdown)
            advanceTimeBy(60_000)
            runCurrent()
            assertEquals(PrepayCountdown.Remaining(9), env.state.countdown)

            // La lectura siguiente del detalle manda lo que de verdad queda (el servidor manda): se toma tal cual.
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 420))
            runCurrent()
            assertEquals(PrepayCountdown.Remaining(7), env.state.countdown)

            // Otro plazo (la revisión de la captura) o ninguno: la cuenta se va, no se inventa otra.
            env.viewModel.onPaymentWait(CurrentWait(WaitKind.ProofReview, 10, 600, env.nanos.nanos()))
            runCurrent()
            assertNull(env.state.countdown)
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 300))
            runCurrent()
            env.viewModel.onPaymentWait(null)
            runCurrent()
            assertNull(env.state.countdown)
        }

    @Test
    fun `C1P-R1-002 la cuenta se pone urgente sola en el umbral, aunque caiga a mitad de un minuto`() =
        runTest {
            for ((totalMinutes, urgentFrom) in listOf(3 to 60L, 8 to 160L, 15 to 180L)) {
                val env = Env(this)
                val totalSeconds = totalMinutes * 60L
                env.viewModel.onPaymentWait(env.paymentWait(totalSeconds, totalMinutes))
                env.viewModel.load()
                runCurrent()

                advanceTimeBy((totalSeconds - urgentFrom) * 1_000 - 1)
                runCurrent()
                assertFalse("$totalMinutes min, justo antes", (env.state.countdown as PrepayCountdown.Remaining).urgent)
                advanceTimeBy(1)
                runCurrent()
                assertTrue("$totalMinutes min, en el umbral", (env.state.countdown as PrepayCountdown.Remaining).urgent)

                advanceTimeBy(urgentFrom * 1_000)
                runCurrent()
                assertEquals(PrepayCountdown.Expired, env.state.countdown)
            }
        }

    @Test
    fun `C1-002 con el aparato dormido la cuenta publicada se atrasa pero no deja enviar despues de vencer`() =
        runTest {
            val env = Env(this)
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 120))
            env.viewModel.load()
            runCurrent()
            env.viewModel.onPhotoPicked(PHOTO_A)
            assertEquals(PrepayCountdown.Remaining(2, urgent = true), env.state.countdown)
            assertTrue(env.state.canSend)

            // Pasan 200 s en el reloj monótono sin que ninguna espera despierte (suspensión, cambio de hora…).
            env.nanos.sleep(200_000)
            env.viewModel.send()
            runCurrent()

            assertEquals(PrepayCountdown.Expired, env.state.countdown)
            assertFalse(env.state.canSend)
            assertEquals(SendState.Idle, env.state.send)
            assertTrue(env.encoder.photos.isEmpty())
            assertEquals(0, env.gateway.count("uploadSlot"))
        }

    @Test
    fun `el pago opcional no tiene plazo y un plazo de pago no le esconde el selector`() =
        runTest {
            for (waitFirst in listOf(true, false)) {
                val env = Env(this)
                env.gateway.infoResult =
                    ApiResult.Success(
                        prepayInfo(status = "awaiting_payment", proofOptional = true, canUploadProof = true),
                    )
                if (waitFirst) env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 0))
                env.viewModel.load()
                runCurrent()
                if (!waitFirst) env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 0))
                runCurrent()
                env.viewModel.onPhotoPicked(PHOTO_A)

                assertNull("$waitFirst", env.state.countdown)
                assertTrue("$waitFirst", env.state.showsProofPicker)
                assertTrue("$waitFirst", env.state.canSend)
            }
        }

    @Test
    fun `C1-002 un plazo de pago que el servidor ya da por vencido se ve vencido y no deja enviar`() =
        runTest {
            for (total in listOf(0, -1, PAYMENT_TOTAL_MINUTES)) {
                val env = Env(this)
                env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 0, totalMinutes = total))
                env.viewModel.load()
                runCurrent()
                env.viewModel.onPhotoPicked(PHOTO_A)

                assertEquals("$total", PrepayCountdown.Expired, env.state.countdown)
                assertFalse("$total", env.state.showsProofPicker)
                assertFalse("$total", env.state.canSend)
                env.viewModel.send()
                runCurrent()
                assertTrue("$total", env.encoder.photos.isEmpty())
            }
        }
}
