package com.tindivo.customer.session

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * La E/S del archivo que se cuelga NUNCA puede terminar tarde sobre una sesión que ya cambió: la marca de la aceptación
 * no se abandona (corre bajo el candado), y todo borrado abandonado se espera antes de entrar.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SupabaseSessionStoreAbandonedIoTest {
    private val past = RESTORE_TIMEOUT_MILLIS + 1

    @Test
    fun `una marca de aceptacion colgada no se abandona y salir espera detras, sin que se reescriba lo cerrado`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    markTermsGate = { gate.await() }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope)
            runCurrent()

            val confirm = async { store.confirmTerms("user-1") }
            runCurrent()
            val out = async { store.signOut() }
            advanceTimeBy(past * 4)
            runCurrent()

            // La marca sigue bajo el candado: ni confirmar ni salir terminaron, y nada quedó escrito a escondidas.
            assertFalse("confirmTerms abandonó la marca", confirm.isCompleted)
            assertFalse(out.isCompleted)

            gate.complete(Unit)
            runCurrent()

            assertTrue(confirm.await())
            assertTrue(out.isCompleted)
            assertEquals(SessionState.SignedOut, store.state.value)
            assertNull("la marca reescribió una sesión cerrada", backend.disk)
        }

    @Test
    fun `entrar espera todos los borrados abandonados, no solo el ultimo`() =
        runTest {
            val clearGate = CompletableDeferred<Unit>()
            val closeNoteGate = CompletableDeferred<Unit>()
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    this.clearGate = { clearGate.await() }
                    markClosePendingGate = { closeNoteGate.await() }
                    signInResult = { testSnapshot("nuevo") }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope)
            runCurrent()

            val out = async { store.signOut() }
            advanceTimeBy(past * 4)
            runCurrent()
            assertTrue("signOut sigue colgado", out.isCompleted)

            // Solo la nota termina; el borrado sigue vivo: entrar tiene que seguir esperando.
            closeNoteGate.complete(Unit)
            runCurrent()
            val early = async { store.signInWithGoogle("id", "nonce", termsPending = false) }
            advanceTimeBy(past)
            runCurrent()
            assertEquals(SignInResult.Failed, early.await())

            clearGate.complete(Unit)
            runCurrent()
            assertEquals(SignInResult.Success, store.signInWithGoogle("id", "nonce", termsPending = false))
        }

    @Test
    fun `un borrado que no responde no se reintenta y salir retiene el candado un solo limite`() =
        runTest {
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    clearGate = { CompletableDeferred<Unit>().await() }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope)
            runCurrent()

            val out = async { store.signOut() }
            advanceTimeBy(past * 3)
            runCurrent()

            assertTrue("signOut sigue colgado", out.isCompleted)
            assertEquals(1, backend.clearCalls)
            assertTrue(store.closePending.value)
        }

    @Test
    fun `si revocar la sesion tardia falla, salir sigue cerrado y no se rompe nada`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    restoreGate = { gate.await() }
                    revokeFails = true
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope)
            val out = async { store.signOut() }
            advanceTimeBy(past)
            runCurrent()
            assertTrue(out.isCompleted)

            gate.complete(Unit)
            runCurrent()

            assertEquals(SessionState.SignedOut, store.state.value)
            assertNull(store.accessToken())
            assertTrue(backend.revoked.isEmpty())
        }
}
