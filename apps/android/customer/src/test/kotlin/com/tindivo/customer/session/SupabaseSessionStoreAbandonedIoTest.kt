package com.tindivo.customer.session

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * La E/S del archivo que se cuelga NUNCA puede terminar tarde sobre una sesión que ya cambió: una llamada al backend que
 * no está escribiendo no se corta (las escrituras paradas, en `SessionStalledWriteTest`), y todo borrado abandonado se
 * espera antes de entrar.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SupabaseSessionStoreAbandonedIoTest {
    private val past = RESTORE_TIMEOUT_MILLIS + 1

    @Test
    fun `sin una escritura en curso que cortar, salir espera detras y no se reescribe lo cerrado`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    markTermsGate = { gate.await() }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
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
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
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
    fun `con el borrado y la nota colgados, la clave se destruye igual y sin sumar otra espera`() =
        runTest {
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    clearGate = { CompletableDeferred<Unit>().await() }
                    markClosePendingGate = { CompletableDeferred<Unit>().await() }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()

            val out = async { store.signOut() }
            advanceTimeBy(past)
            runCurrent()
            assertEquals("la clave esperó a la nota", 1, backend.destroyKeysCalls)

            advanceTimeBy(past)
            runCurrent()
            assertTrue("tardó más de dos límites", out.isCompleted)
            assertTrue(store.closePending.value)
        }

    @Test
    fun `una destruccion de la clave que termina tarde no alcanza a la sesion siguiente`() =
        runTest {
            val keysGate = CompletableDeferred<Unit>()
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    clearFailuresLeft = Int.MAX_VALUE
                    destroyKeysGate = { keysGate.await() }
                    signInResult = { testSnapshot("nuevo") }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()
            val out = async { store.signOut() }
            advanceTimeBy(past)
            runCurrent()
            assertTrue(out.isCompleted)

            val early = async { store.signInWithGoogle("id", "nonce", termsPending = false) }
            advanceTimeBy(past)
            runCurrent()
            assertEquals("entró con la destrucción de la clave aún viva", SignInResult.Failed, early.await())

            keysGate.complete(Unit)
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
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()

            val start = currentTime
            val out = async { store.signOut() }
            advanceTimeBy(RESTORE_TIMEOUT_MILLIS - 1)
            runCurrent()
            assertFalse("el candado se soltó antes del limite", out.isCompleted)
            advanceTimeBy(2)
            runCurrent()

            assertTrue("signOut sigue colgado", out.isCompleted)
            assertTrue("tardo mas de un limite", currentTime - start <= past)
            assertEquals(1, backend.clearCalls)
            assertTrue(store.closePending.value)
        }

    @Test
    fun `entrar tras abandonarse el borrado de Reintentar falla y no deja que el borrado tardio destruya la nueva`() =
        runTest {
            val clearGate = CompletableDeferred<Unit>()
            val backend =
                FakeBackend().apply {
                    closePendingFlag = true
                    this.clearGate = { clearGate.await() }
                    signInResult = { testSnapshot("nuevo") }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()
            assertTrue(store.closePending.value)

            val retry = async { store.retryClose() }
            runCurrent()
            // Antes de los 15 s: el borrado aun no esta abandonado y la cola esta vacia; entrar se queda esperando el candado.
            advanceTimeBy(5_000)
            val signIn = async { store.signInWithGoogle("id", "nonce", termsPending = false) }
            runCurrent()
            advanceTimeBy(RESTORE_TIMEOUT_MILLIS)
            runCurrent()

            assertFalse(retry.await())
            assertEquals("la entrada paso por encima de un borrado vivo", SignInResult.Failed, signIn.await())
            assertEquals(SessionState.SignedOut, store.state.value)

            clearGate.complete(Unit)
            runCurrent()
            assertEquals(SignInResult.Success, store.signInWithGoogle("id", "nonce", termsPending = false))
        }

    @Test
    fun `con un borrado abandonado vivo no se lanza otro y cerrar de nuevo no espera`() =
        runTest {
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    clearGate = { CompletableDeferred<Unit>().await() }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()
            val first = async { store.signOut() }
            advanceTimeBy(past)
            runCurrent()
            assertTrue(first.isCompleted)
            assertEquals(1, backend.clearCalls)

            val retry = async { store.retryClose() }
            runCurrent()

            assertTrue("Reintentar espero otro limite", retry.isCompleted)
            assertFalse(retry.await())
            assertEquals("se lanzo otro borrado", 1, backend.clearCalls)
            assertTrue(store.closePending.value)
        }

    @Test
    fun `cancelar a quien llama durante la revocacion tardia no corta la revocacion`() =
        runTest {
            val restoreGate = CompletableDeferred<Unit>()
            val revokeGate = CompletableDeferred<Unit>()
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("t1")
                    this.restoreGate = { restoreGate.await() }
                    clearGate = { CompletableDeferred<Unit>().await() }
                    this.revokeGate = { revokeGate.await() }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            val out = async { store.signOut() }
            advanceTimeBy(past)
            runCurrent()

            // salir retiene el candado (borrado colgado); quien llama se pone en la cola ANTES de que termine la restauracion.
            val caller = async { store.accessToken() }
            runCurrent()
            restoreGate.complete(Unit)
            runCurrent()
            advanceTimeBy(past)
            runCurrent()
            assertTrue(out.isCompleted)
            assertEquals("la revocacion no arranco en quien llama", 1, backend.revokeAttempts)

            // Quien llama es quien está dentro de la revocación (no la corrutina de init): sigue sin terminar.
            assertFalse("quien llama ya habia terminado", caller.isCompleted)
            caller.cancel()
            runCurrent()
            revokeGate.complete(Unit)
            runCurrent()

            assertEquals(listOf("t1"), backend.revoked)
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
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            val out = async { store.signOut() }
            advanceTimeBy(past)
            runCurrent()
            assertTrue(out.isCompleted)

            gate.complete(Unit)
            runCurrent()

            assertEquals(SessionState.SignedOut, store.state.value)
            assertNull(store.accessToken())
            assertEquals("no se intento revocar", 1, backend.revokeAttempts)
            assertTrue(backend.revoked.isEmpty())
        }
}
