package com.tindivo.customer.session

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.ConnectException

/**
 * «Cerrar sesión» con el token vencido, sin red y consultas que no paran: cada una pide el candado y su refresco tarda en
 * fallar. Quien cierra se pone en la cola UNA vez y le toca; antes volvía a pedir el candado cada 5 s, perdía su turno y no
 * cerraba nunca (M1 de la revisión de C3-E-R1-02).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionCloseQueueTest {
    private val backend =
        FakeBackend().apply {
            stored = testSnapshot("vencido", expiresIn = -1)
            refreshResult = {
                delay(REFRESH_FAILS_MILLIS)
                throw ConnectException("sin red")
            }
        }

    private fun TestScope.store() =
        SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)

    /** [queries] pantallas que consultan cada 8 s; cada petición deja de esperar la sesión a los 30 s, como la app. */
    private fun TestScope.poll(
        store: SupabaseSessionStore,
        queries: Int,
    ) = repeat(queries) {
        backgroundScope.launch {
            while (true) {
                launch { withTimeoutOrNull(REQUEST_BUDGET_MILLIS) { store.accessToken() } }
                delay(POLL_MILLIS)
            }
        }
    }

    private fun closesWith(queries: Int) =
        runTest {
            val store = store()
            poll(store, queries)
            advanceTimeBy(WARM_UP_MILLIS)

            // En segundo plano: si no cierra nunca, la prueba falla en vez de esperarlo para siempre.
            val out = backgroundScope.async { store.signOutIf("user-1") }
            advanceTimeBy(REQUEST_BUDGET_MILLIS + 2 * REFRESH_FAILS_MILLIS)
            runCurrent()

            assertTrue("no cerró: perdió su turno", out.isCompleted)
            assertTrue(out.await())
            assertEquals(SessionState.SignedOut, store.state.value)
            assertFalse(store.closePending.value)
        }

    @Test
    fun `con una consulta en cola, cerrar llega a su turno`() = closesWith(queries = 1)

    @Test
    fun `con dos consultas en cola, cerrar llega a su turno`() = closesWith(queries = 2)

    @Test
    fun `con tres consultas en cola, cerrar llega a su turno`() = closesWith(queries = 3)

    @Test
    fun `con cuatro consultas en cola, cerrar llega a su turno`() = closesWith(queries = 4)

    @Test
    fun `si quien cierra se va mientras espera, se cierra igual y el candado queda libre`() =
        runTest {
            val store = store()
            poll(store, queries = 3)
            advanceTimeBy(WARM_UP_MILLIS)

            val out = backgroundScope.async { store.signOutIf("user-1") }
            runCurrent()
            out.cancel()
            advanceTimeBy(REQUEST_BUDGET_MILLIS + 2 * REFRESH_FAILS_MILLIS)
            runCurrent()

            assertEquals(SessionState.SignedOut, store.state.value)
            val next = backgroundScope.async { store.accessToken() }
            runCurrent()
            assertTrue("el candado quedó tomado", next.isCompleted)
            assertNull(next.await())
        }

    private companion object {
        const val REFRESH_FAILS_MILLIS = 10_000L
        const val POLL_MILLIS = 8_000L
        const val REQUEST_BUDGET_MILLIS = 30_000L
        const val WARM_UP_MILLIS = 20_000L
    }
}
