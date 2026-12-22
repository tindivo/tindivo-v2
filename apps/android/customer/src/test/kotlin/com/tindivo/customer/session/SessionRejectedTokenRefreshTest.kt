package com.tindivo.customer.session

import com.tindivo.core.network.AccessTokenSource
import com.tindivo.core.network.TokenRefreshGate
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * CAX-002: un 401 de la cuenta A no puede cerrar la sesión de la cuenta B. El refresco va atado al token rechazado y la
 * decisión de refrescar o cerrar se toma bajo el mismo candado que comprueba que la sesión vigente sigue siendo la de
 * ese token.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionRejectedTokenRefreshTest {
    // El hueco real entre «el gate vio a A» y «el gate pide refrescar»: la prueba lo detiene con un par de señales.
    private class PausedAfterToken(
        private val store: SessionStore,
    ) : AccessTokenSource {
        val reached = CompletableDeferred<Unit>()
        val proceed = CompletableDeferred<Unit>()

        override suspend fun accessToken(): String? =
            store.accessToken().also {
                reached.complete(Unit)
                proceed.await()
            }

        override suspend fun refresh(): String? = store.refresh()

        override suspend fun refresh(rejected: String): String? = store.refresh(rejected)
    }

    @Test
    fun `el 401 de A que llega cuando ya entro B no refresca ni cierra la sesion de B aunque Auth falle`() =
        runTest {
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("tokenA")
                    clearErasesStored = true
                    refreshResult = { error("Auth rechaza") }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()
            val source = PausedAfterToken(store)
            val gate = TokenRefreshGate(source)

            // Una petición de A recibe 401: el gate ve que A sigue vigente y se detiene antes de refrescar.
            val replacement = async { gate.replacementFor("tokenA") }
            runCurrent()
            source.reached.await()

            // A sale y B entra en ese hueco.
            store.signOut()
            backend.signInResult = { TokenSnapshot("tokenB", "user-2", TEST_NOW + 3600) }
            assertEquals(SignInResult.Success, store.signInWithGoogle("id", "nonce", termsPending = false))
            val clearsBefore = backend.clearCalls

            source.proceed.complete(Unit)
            runCurrent()

            // La sesión de B sobrevive: ni refresco ni borrado. El gate devuelve el token vigente (el de B); el reintento
            // de la petición de A saldría con él y `ExpectedAccountInterceptor` lo frena si la petición era de A.
            assertEquals("tokenB", replacement.await())
            assertEquals(0, backend.refreshCalls)
            assertEquals(clearsBefore, backend.clearCalls)
            assertEquals(SessionState.SignedIn("user-2"), store.state.value)
            assertEquals("tokenB", store.accessToken())
        }

    @Test
    fun `sin sesion un refresco atado a un token viejo no hace nada`() =
        runTest {
            val backend = FakeBackend().apply { refreshResult = { error("no debe llamarse") } }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()

            assertNull(store.refresh("tokenA"))
            assertEquals(0, backend.refreshCalls)
            assertEquals(0, backend.clearCalls)
        }

    @Test
    fun `con el mismo token rechazado vigente el refresco que falla sigue cerrando la sesion`() =
        runTest {
            val backend =
                FakeBackend().apply {
                    stored = testSnapshot("tokenA")
                    refreshResult = { error("Auth rechaza") }
                }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()

            assertNull(store.refresh("tokenA"))
            assertEquals(1, backend.refreshCalls)
            assertEquals(SessionState.SignedOut, store.state.value)
        }
}
