package com.tindivo.customer.feature.orders

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * C1-002 (Ronda 2): el aparato se suspende con el plazo de pago a la vista y vuelve a primer plano sin que llegue un
 * `currentWait` nuevo (la lectura del detalle se retiene o falla: `onPaymentWait` no se vuelve a llamar). Sin tocar
 * «Enviar», la cuenta publicada tiene que quedar vigente en cuanto la pantalla vuelve a primer plano (`onForeground`, que
 * llama la pantalla al reanudarse; la prueba de pantalla es `PrepayForegroundScreenTest`): nada de los minutos de antes
 * de dormir. El bloqueo del envío sigue probado en `PrepayPaymentWaitTest`.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayForegroundCountdownTest : PrepayHarness() {
    @Test
    fun `C1-002 al volver a primer plano tras vencer el plazo dormido la cuenta se ve vencida sin tocar Enviar`() =
        runTest {
            val env = Env(this)
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 120))
            env.viewModel.load()
            runCurrent()
            env.viewModel.onPhotoPicked(PHOTO_A)
            assertEquals(PrepayCountdown.Remaining(2, urgent = true), env.state.countdown)
            assertTrue(env.state.showsProofPicker)

            // La pantalla pasa a segundo plano, el aparato duerme 200 s (ninguna espera despierta) y vuelve. El detalle
            // no trae un plazo nuevo: la consulta sigue retenida o falló.
            env.stopObserving()
            env.nanos.sleep(200_000)
            env.startObserving()
            env.viewModel.onForeground()
            // Ya, sin esperar a ninguna corrutina: la pantalla no puede pintar un cuadro con los minutos de antes.
            assertEquals(PrepayCountdown.Expired, env.state.countdown)
            runCurrent()

            assertEquals(PrepayCountdown.Expired, env.state.countdown)
            assertFalse(env.state.showsProofPicker)
            assertFalse(env.state.canSend)
            assertEquals(SendState.Idle, env.state.send)
            assertEquals(0, env.gateway.count("uploadSlot"))
        }

    @Test
    fun `C1-002 al volver a primer plano con el plazo aun vivo la cuenta se corrige y sigue al minuto real`() =
        runTest {
            val env = Env(this)
            env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 180))
            env.viewModel.load()
            runCurrent()
            assertEquals(PrepayCountdown.Remaining(3, urgent = true), env.state.countdown)

            // Duerme 90 s: quedan 90 s de verdad, es decir, «2 min»; el siguiente cambio es dentro de 30 s.
            env.stopObserving()
            env.nanos.sleep(90_000)
            env.startObserving()
            env.viewModel.onForeground()
            assertEquals(PrepayCountdown.Remaining(2, urgent = true), env.state.countdown)
            runCurrent()
            assertEquals(PrepayCountdown.Remaining(2, urgent = true), env.state.countdown)

            // La espera de antes de dormir (60 s desde el principio) ya no manda: a los 30 s se ve «1 min».
            advanceTimeBy(30_000)
            runCurrent()
            assertEquals(PrepayCountdown.Remaining(1, urgent = true), env.state.countdown)
            advanceTimeBy(60_000)
            runCurrent()
            assertEquals(PrepayCountdown.Expired, env.state.countdown)
        }
}
