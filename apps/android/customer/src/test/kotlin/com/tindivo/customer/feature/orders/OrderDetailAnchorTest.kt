package com.tindivo.customer.feature.orders

import android.os.SystemClock
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration

/**
 * C1-003: el servidor calcula `remainingSeconds` al responder; la respuesta tarda en llegar. El reloj monótono del plazo
 * se ancla al instante de ANTES de enviar la consulta: el transporte nunca regala tiempo. Con Robolectric el reloj
 * monótono (`SystemClock.elapsedRealtimeNanos`) solo avanza cuando la prueba lo mueve: aquí, mientras «viaja» la
 * respuesta.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
class OrderDetailAnchorTest : OrderDetailHarness() {
    private fun bodyWithWait(remainingSeconds: Int): String =
        detailJson(status = "pending_acceptance").replace(
            "\"driver\":null}}",
            "\"driver\":null,\"currentWait\":{\"kind\":\"acceptance\",\"startedAt\":\"2026-12-08T22:59:14Z\"," +
                "\"deadlineAt\":\"2026-12-08T23:07:14Z\",\"totalMinutes\":8," +
                "\"remainingSeconds\":$remainingSeconds}}}",
        )

    /** Cada respuesta tarda [TRANSPORT] en llegar: el reloj monótono avanza mientras el servidor la manda. */
    private fun slowServer(remainingSeconds: Int) {
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    ShadowSystemClock.advanceBy(TRANSPORT)
                    return response(200, bodyWithWait(remainingSeconds))
                }
            }
    }

    private fun anchorOf(state: OrderDetailUiState): Long? =
        (state as? OrderDetailUiState.Loaded)?.order?.currentWait?.anchorNanos

    @Test
    fun `C1-003 una respuesta que tarda 10 s no suma esos 10 s al plazo`() =
        runTest {
            slowServer(remainingSeconds = 20)
            val beforeRequest = SystemClock.elapsedRealtimeNanos()
            val viewModel = viewModel()
            backgroundScope.launch(dispatcher) { viewModel.state.collect {} }

            val wait = (viewModel.state.value as? OrderDetailUiState.Loaded)?.order?.currentWait
            assertEquals(beforeRequest, wait?.anchorNanos)
            // Al llegar quedan unos 10 s, no 20: el reloj dice lo que de verdad queda, o menos.
            val clock = waitClockOf(requireNotNull(wait), SystemClock.elapsedRealtimeNanos())
            assertEquals(AcceptanceClock.Running(secondsLeft = 10, urgent = true), clock)
        }

    @Test
    fun `C1-003 al volver a consultar el ancla tambien es la de antes de enviar`() =
        runTest {
            slowServer(remainingSeconds = 20)
            val viewModel = viewModel()
            backgroundScope.launch(dispatcher) { viewModel.state.collect {} }

            ShadowSystemClock.advanceBy(Duration.ofSeconds(BETWEEN_POLLS_SECONDS))
            val beforeSecond = SystemClock.elapsedRealtimeNanos()
            release.send(Unit)

            assertEquals(2, server.requestCount)
            assertEquals(beforeSecond, anchorOf(viewModel.state.value))
        }

    @Test
    fun `el ancla sale del mismo reloj monotono inyectado que usa la cuenta`() =
        runTest {
            slowServer(remainingSeconds = 20)
            val viewModel = viewModel(nanoClock = MonotonicClock { INJECTED_NOW })
            backgroundScope.launch(dispatcher) { viewModel.state.collect {} }

            assertEquals(INJECTED_NOW, anchorOf(viewModel.state.value))
        }

    private companion object {
        const val INJECTED_NOW = 42_000_000_000L
        val TRANSPORT: Duration = Duration.ofSeconds(10)
        const val BETWEEN_POLLS_SECONDS = 8L
    }
}
