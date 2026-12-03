package com.tindivo.customer.session

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** La guarda de misma cuenta (`AccountEpoch` y los helpers de sesión), con tiempo virtual. */
@OptIn(ExperimentalCoroutinesApi::class)
class AccountEpochTest {
    private val store = FakeSessionStore(SessionState.SignedIn("a"))
    private val epoch = AccountEpoch(store)

    @Test
    fun `con la misma generacion y la misma cuenta sigue vigente`() {
        assertTrue(epoch.isCurrent(epoch.generation, "a"))
    }

    @Test
    fun `avanzar la generacion deja sin vigencia lo anotado antes`() {
        val started = epoch.generation
        epoch.advance()
        assertFalse(epoch.isCurrent(started, "a"))
        assertTrue(epoch.isCurrent(epoch.generation, "a"))
    }

    @Test
    fun `una sesion de otra cuenta no es vigente aunque la generacion no haya avanzado`() {
        val started = epoch.generation
        store.switchTo("b")
        assertFalse(epoch.isCurrent(started, "a"))
    }

    @Test
    fun `una sesion cerrada no es vigente`() {
        val started = epoch.generation
        store.switchToSignedOut()
        assertFalse(epoch.isCurrent(started, "a"))
    }

    @Test
    fun `guarded devuelve el resultado si nada cambio`() =
        runTest {
            assertEquals("ok", epoch.guarded(epoch.generation, "a") { "ok" })
        }

    @Test
    fun `guarded descarta el resultado si la cuenta cambia a mitad de la peticion`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val started = epoch.generation
            val late =
                async {
                    epoch.guarded(started, "a") {
                        gate.await()
                        "tardio"
                    }
                }
            runCurrent()

            store.switchTo("b")
            gate.complete(Unit)
            advanceUntilIdle()

            assertNull(late.await())
        }

    @Test
    fun `guarded descarta el resultado si la generacion avanza a mitad de la peticion`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            val started = epoch.generation
            val late =
                async {
                    epoch.guarded(started, "a") {
                        gate.await()
                        "tardio"
                    }
                }
            runCurrent()

            epoch.advance()
            gate.complete(Unit)
            advanceUntilIdle()

            assertNull(late.await())
        }

    @Test
    fun `guarded deja subir la cancelacion de la corrutina en vuelo`() =
        runTest {
            val gate = CompletableDeferred<Unit>()
            var returned = false
            val job =
                launch {
                    epoch.guarded(epoch.generation, "a") {
                        gate.await()
                        "tardio"
                    }
                    returned = true
                }
            runCurrent()

            job.cancelAndJoin()

            assertTrue(job.isCancelled)
            assertFalse(returned)
        }

    @Test
    fun `guarded no traga una CancellationException lanzada por la llamada`() =
        runTest {
            try {
                epoch.guarded<String>(epoch.generation, "a") { throw CancellationException("cancelada") }
                fail("la cancelacion no debia tragarse")
            } catch (expected: CancellationException) {
                assertEquals("cancelada", expected.message)
            }
        }

    @Test
    fun `guarded deja subir cualquier otro error de la llamada`() =
        runTest {
            try {
                epoch.guarded<String>(epoch.generation, "a") { error("fallo") }
                fail("el error debia subir")
            } catch (expected: IllegalStateException) {
                assertEquals("fallo", expected.message)
            }
        }

    @Test
    fun `signedInAccount e isSignedInAs leen la sesion vigente`() {
        assertEquals("a", store.signedInAccount())
        assertTrue(store.isSignedInAs("a"))
        assertFalse(store.isSignedInAs("b"))
        store.switchToSignedOut()
        assertNull(store.signedInAccount())
        assertFalse(store.isSignedInAs("a"))
    }

    @Test
    fun `la sesion ya leida tambien dice si es de la cuenta`() {
        assertTrue(SessionState.SignedIn("a").isSignedInAs("a"))
        assertFalse(SessionState.SignedIn("b").isSignedInAs("a"))
        assertFalse(SessionState.SignedOut.isSignedInAs("a"))
        assertFalse(SessionState.Unknown.isSignedInAs("a"))
    }

    @Test
    fun `endedFor es cierto con la sesion cerrada o con otra cuenta y falso con la misma o sin leer`() {
        assertFalse(SessionState.SignedIn("a").endedFor("a"))
        assertTrue(SessionState.SignedIn("b").endedFor("a"))
        assertTrue(SessionState.SignedOut.endedFor("a"))
        assertFalse(SessionState.Unknown.endedFor("a"))
    }

    @Test
    fun `una pantalla abierta sin cuenta ve como otra a cualquier cuenta con sesion`() {
        assertTrue(SessionState.SignedIn("a").endedFor(null))
        assertTrue(SessionState.SignedOut.endedFor(null))
        assertFalse(SessionState.Unknown.endedFor(null))
    }
}
