package com.tindivo.customer.session

import kotlinx.coroutines.CompletableDeferred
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
import org.junit.Test
import kotlin.coroutines.cancellation.CancellationException

/**
 * Lo que pasa cuando la restauración llega tarde, después de que salir, entrar o los demás caminos ya fallaron por
 * tiempo (RESTORE_TIMEOUT_MILLIS): ninguna sesión vuelve ni queda sin revocar, y nada espera para siempre.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SupabaseSessionStoreRestoreTimeoutLateTest {
    private val past = RESTORE_TIMEOUT_MILLIS + 1

    private fun TestScope.hungStore(
        gate: CompletableDeferred<Unit> = CompletableDeferred(),
    ): Pair<SupabaseSessionStore, FakeBackend> {
        val backend =
            FakeBackend().apply {
                stored = testSnapshot("t1")
                restoreGate = { gate.await() }
            }
        return SupabaseSessionStore(backend, testClock, backgroundScope) to backend
    }

    @Test
    fun `salir con la restauracion colgada y luego terminar deja la sesion cerrada y la revoca`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val (store, backend) = hungStore(gate)
            val out = async { store.signOut() }
            advanceTimeBy(past)
            runCurrent()
            assertTrue(out.isCompleted)
            assertEquals(SessionState.SignedOut, store.state.value)

            gate.complete(Unit)
            runCurrent()

            assertEquals(SessionState.SignedOut, store.state.value)
            assertNull(store.accessToken())
            assertEquals(listOf("t1"), backend.revoked)
        }

    @Test
    fun `entrar tras un cierre con la restauracion aun colgada falla y no escribe nada`() =
        runTest {
            val (store, backend) = hungStore()
            val out = async { store.signOut() }
            advanceTimeBy(past)
            runCurrent()
            assertTrue(out.isCompleted)
            backend.signInResult = { testSnapshot("nuevo") }

            val result = async { store.signInWithGoogle("id", "nonce", termsPending = false) }
            advanceTimeBy(past)
            runCurrent()

            assertEquals(SignInResult.Failed, result.await())
            assertEquals(SessionState.SignedOut, store.state.value)
        }

    @Test
    fun `entrar despues de que la restauracion tardia termino funciona y la sesion vieja no vuelve`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val (store, backend) = hungStore(gate)
            val out = async { store.signOut() }
            advanceTimeBy(past)
            runCurrent()
            assertTrue(out.isCompleted)
            backend.signInResult = { testSnapshot("nuevo") }

            gate.complete(Unit)
            runCurrent()

            assertEquals(SignInResult.Success, store.signInWithGoogle("id", "nonce", termsPending = false))
            assertEquals("nuevo", store.accessToken())
            assertEquals(listOf("t1"), backend.revoked)
        }

    @Test
    fun `refresh con la restauracion colgada devuelve null en tiempo acotado`() =
        runTest {
            val (store, backend) = hungStore()
            val result = async { store.refresh() }
            advanceTimeBy(past)
            runCurrent()

            assertTrue("refresh sigue colgado", result.isCompleted)
            assertNull(result.await())
            assertEquals(0, backend.refreshCalls)
        }

    @Test
    fun `accessGrant con la restauracion colgada falla en local, sin token y sin salir sin autorizar`() =
        runTest {
            val (store, _) = hungStore()
            val result = async { store.accessGrant() }
            advanceTimeBy(past)
            runCurrent()

            assertTrue("accessGrant sigue colgado", result.isCompleted)
            val grant = result.await()
            assertNull(grant.token)
            assertTrue(grant.onlyForTermsAcceptance)
            assertFalse(grant.termsPending)
        }

    @Test
    fun `signOutIf signOutLocally y retryClose con la restauracion colgada devuelven false en tiempo acotado`() =
        runTest {
            val (store, backend) = hungStore()
            val results =
                listOf(
                    async { store.signOutIf("user-1") },
                    async { store.signOutLocally("user-1") },
                    async { store.retryClose() },
                )
            advanceTimeBy(past)
            runCurrent()

            assertTrue(results.all { it.isCompleted })
            assertEquals(listOf(false, false, false), results.map { it.await() })
            assertEquals(0, backend.clearCalls)
        }

    @Test
    fun `una restauracion que termina cancelada cuenta como restauracion fallida y salir sigue funcionando`() =
        runTest {
            val backend = FakeBackend().apply { restoreGate = { throw CancellationException("cancelada por dentro") } }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope)
            runCurrent()

            assertEquals(SessionState.SignedOut, store.state.value)
            assertNull(store.accessToken())
            store.signOut()
            assertEquals(1, backend.clearCalls)
        }

    @Test
    fun `salir con el borrado colgado termina en tiempo acotado, avisa del cierre pendiente y entrar espera`() =
        runTest {
            val clearGate = CompletableDeferred<Unit>()
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    this.clearGate = { clearGate.await() }
                    signInResult = { testSnapshot("nuevo") }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope)
            runCurrent()

            val out = async { store.signOut() }
            advanceTimeBy(past * 5)
            runCurrent()

            assertTrue("signOut sigue colgado con el borrado", out.isCompleted)
            assertEquals(SessionState.SignedOut, store.state.value)
            assertTrue(store.closePending.value)

            val signIn = async { store.signInWithGoogle("id", "nonce", termsPending = false) }
            advanceTimeBy(past)
            runCurrent()
            assertEquals(SignInResult.Failed, signIn.await())

            clearGate.complete(Unit)
            runCurrent()
            assertEquals(SignInResult.Success, store.signInWithGoogle("id", "nonce", termsPending = false))
        }

    @Test
    fun `confirmar los terminos con la marca colgada devuelve false en tiempo acotado`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    markTermsGate = { gate.await() }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope)
            runCurrent()

            val result = async { store.confirmTerms("user-1") }
            advanceTimeBy(past)
            runCurrent()

            assertTrue("confirmTerms sigue colgado", result.isCompleted)
            assertFalse(result.await())
        }
}
