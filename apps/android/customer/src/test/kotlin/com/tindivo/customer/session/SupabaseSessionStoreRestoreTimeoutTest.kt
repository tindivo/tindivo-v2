package com.tindivo.customer.session

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import kotlin.coroutines.cancellation.CancellationException

/**
 * Si la restauración del archivo cifrado no responde (Keystore o disco), ninguna llamada se queda esperando para
 * siempre: tras [RESTORE_TIMEOUT_MILLIS] sale por su camino de fallo de siempre, y la sesión no se pierde si la
 * restauración termina después.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SupabaseSessionStoreRestoreTimeoutTest {
    private fun TestScope.hungStore(
        gate: CompletableDeferred<Unit> = CompletableDeferred(),
    ): Pair<SupabaseSessionStore, FakeBackend> {
        val backend =
            FakeBackend().apply {
                stored = testSnapshot("t1")
                restoreGate = { gate.await() }
            }
        return SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined) to backend
    }

    @Test
    fun `entrar con la restauracion colgada falla en tiempo acotado`() =
        runTest {
            val (store, _) = hungStore()
            val result = async { store.signInWithGoogle("id", "nonce", termsPending = false) }
            runCurrent()
            assertFalse(result.isCompleted)

            advanceTimeBy(RESTORE_TIMEOUT_MILLIS + 1)
            runCurrent()

            assertTrue("signInWithGoogle sigue colgado", result.isCompleted)
            assertEquals(SignInResult.Failed, result.await())
        }

    @Test
    fun `confirmar los terminos con la restauracion colgada devuelve false en tiempo acotado`() =
        runTest {
            val (store, backend) = hungStore()
            val result = async { store.confirmTerms("user-1") }
            runCurrent()

            advanceTimeBy(RESTORE_TIMEOUT_MILLIS + 1)
            runCurrent()

            assertTrue("confirmTerms sigue colgado", result.isCompleted)
            assertFalse(result.await())
            assertEquals(0, backend.markTermsCalls)
        }

    @Test
    fun `pedir el token con la restauracion colgada devuelve null en tiempo acotado`() =
        runTest {
            val (store, _) = hungStore()
            val result = async { store.accessToken() }
            runCurrent()

            advanceTimeBy(RESTORE_TIMEOUT_MILLIS + 1)
            runCurrent()

            assertTrue("accessToken sigue colgado", result.isCompleted)
            assertNull(result.await())
            assertEquals(SessionState.Unknown, store.state.value)
        }

    @Test
    fun `salir con la restauracion colgada termina y deja la sesion cerrada`() =
        runTest {
            val (store, backend) = hungStore()
            val result = async { store.signOut() }
            runCurrent()

            advanceTimeBy(RESTORE_TIMEOUT_MILLIS + 1)
            runCurrent()

            assertTrue("signOut sigue colgado", result.isCompleted)
            assertEquals(SessionState.SignedOut, store.state.value)
            assertEquals(1, backend.clearCalls)
        }

    @Test
    fun `quien llama y se cancela con la restauracion colgada recibe la cancelacion`() =
        runTest {
            val (store, _) = hungStore()
            val result = async { store.accessToken() }
            runCurrent()

            result.cancel()
            runCurrent()

            try {
                result.await()
                fail("debía propagar la cancelación")
            } catch (_: CancellationException) {
                // esperado
            }
            assertTrue(result.isCancelled)
        }

    @Test
    fun `si la restauracion termina despues del limite la sesion no se pierde`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val (store, _) = hungStore(gate)
            val first = async { store.accessToken() }
            advanceTimeBy(RESTORE_TIMEOUT_MILLIS + 1)
            runCurrent()
            assertNull(first.await())

            gate.complete(Unit)
            runCurrent()

            assertEquals(SessionState.SignedIn("user-1"), store.state.value)
            assertEquals("t1", store.accessToken())
        }

    @Test
    fun `una restauracion lenta pero dentro del limite no cambia nada`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val (store, _) = hungStore(gate)
            val token = async { store.accessToken() }
            advanceTimeBy(RESTORE_TIMEOUT_MILLIS - 1)
            runCurrent()
            assertFalse(token.isCompleted)

            gate.complete(Unit)
            runCurrent()

            assertEquals("t1", token.await())
            assertEquals(SessionState.SignedIn("user-1"), store.state.value)
        }
}
