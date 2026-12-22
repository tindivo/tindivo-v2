package com.tindivo.customer.session

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Una lectura del archivo que se cuelga y despierta tarde, con el [GoTrueAuthBackend] de verdad y un archivo que se
 * bloquea de verdad (hilos reales, latch): no puede borrar ni destruir las claves de una sesión escrita después.
 *
 * Hilos reales, `Thread.sleep` y sondeo (margen de 10 s) a propósito: `SessionFile.read` es E/S bloqueante que no
 * suspende, así que con un despachador de pruebas como `io` correría en el hilo de la prueba y congelaría el reloj
 * virtual. Un hilo real con un latch es la única forma honesta de simular un disco o un Keystore que no responde.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionLateRestoreRealBackendTest {
    private val server = MockWebServer()
    private val now = 1_000_000L
    private val clock = Clock.fixed(Instant.ofEpochSecond(now), ZoneOffset.UTC)
    private val client =
        OkHttpClient
            .Builder()
            .followRedirects(false)
            .retryOnConnectionFailure(false)
            .build()

    /** Su lectura se bloquea hasta [release]; al despertar, lo ilegible se borra solo si [cleanUp] lo permite. */
    private class BlockingFile(
        private val content: String? = null,
    ) : SessionFile {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val readFinished = CountDownLatch(1)

        @Volatile
        var plain: String? = null

        @Volatile
        var deletes = 0

        @Volatile
        var writes = 0

        override fun read(): String? = read { true }

        override fun read(cleanUp: () -> Boolean): String? {
            started.countDown()
            release.await()
            // Lo guardado ya no se entiende (la clave cambió): el archivo de verdad lo borraría y destruiría las claves.
            if (cleanUp()) {
                deletes++
                plain = null
            }
            readFinished.countDown()
            return content
        }

        override fun write(plain: String) {
            writes++
            this.plain = plain
        }

        override fun delete() {
            deletes++
            plain = null
        }
    }

    @Before
    fun setUp() {
        server.start()
    }

    @After
    fun tearDown() {
        server.close()
    }

    private fun backend(file: SessionFile) =
        GoTrueAuthBackend(server.url("/auth/v1/"), "pk-prueba", client, file, clock, Dispatchers.IO)

    private fun tokens(access: String) =
        MockResponse
            .Builder()
            .code(200)
            .addHeader("Content-Type", "application/json")
            .body(
                """{"access_token":"$access","token_type":"bearer","expires_in":3600,""" +
                    """"refresh_token":"r-$access","user":{"id":"user-1","email":"cliente@correo.pe"}}""",
            ).build()

    // Los saltos a hilos reales (E/S) no los mueve el reloj virtual: se deja correr el planificador hasta que se cumpla.
    private fun TestScope.settle(cond: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (!cond() && System.nanoTime() < end) {
            runCurrent()
            Thread.sleep(5)
        }
        runCurrent()
        assertTrue("la condición no se cumplió a tiempo", cond())
    }

    @Test
    fun `una lectura tardia que SI encuentra sesion tras salir se revoca en el servidor y no vuelve`() =
        runTest {
            val old =
                """{"accessToken":"acceso-viejo","refreshToken":"r-viejo","userId":"user-1",""" +
                    """"expiresAtEpochSeconds":9999999999,"termsAccepted":true}"""
            val file = BlockingFile(content = old)
            server.enqueue(MockResponse.Builder().code(204).build())
            val store = SupabaseSessionStore(backend(file), clock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()
            settle { file.started.count == 0L }

            val out = async { store.signOut() }
            advanceTimeBy(RESTORE_TIMEOUT_MILLIS + 1)
            settle { out.isCompleted }

            file.release.countDown()
            settle { server.requestCount == 1 }

            val logout = server.takeRequest()
            assertEquals("Bearer acceso-viejo", logout.headers["Authorization"])
            assertEquals("/auth/v1/logout", logout.url.encodedPath)
            assertEquals(SessionState.SignedOut, store.state.value)
            assertNull(store.accessToken())
            assertNull(file.plain)
        }

    @Test
    fun `la guarda de epoca no publica la sesion que una lectura leyo tarde pero se la devuelve al almacen`() =
        runBlocking {
            val old =
                """{"accessToken":"acceso-viejo","refreshToken":"r-viejo","userId":"user-1",""" +
                    """"expiresAtEpochSeconds":9999999999,"termsAccepted":true}"""
            val file = BlockingFile(content = old)
            val backend = backend(file)
            val restoring = async(Dispatchers.Default) { backend.restore() }
            assertTrue(file.started.await(5, TimeUnit.SECONDS))

            backend.clear()
            file.release.countDown()

            // Se devuelve para que el almacén la revoque...
            assertEquals("acceso-viejo", restoring.await()?.accessToken)
            // ...pero no quedó publicada: no hay sesión que refrescar.
            try {
                backend.refresh()
                fail("la sesión tardía quedó publicada")
            } catch (_: IllegalStateException) {
                // esperado: checkNotNull(stored)
            }
        }

    @Test
    fun `la lectura que despierta tarde no borra la sesion que se escribio despues (el backend solo)`() =
        runBlocking {
            val file = BlockingFile()
            val backend = backend(file)
            val restoring = async(Dispatchers.Default) { backend.restore() }
            assertTrue(file.started.await(5, TimeUnit.SECONDS))

            // Otra sesión reemplaza lo guardado mientras la lectura sigue bloqueada.
            backend.clear()
            file.write("""{"sesion":"nueva"}""")
            val deletesBefore = file.deletes
            file.release.countDown()

            assertNull(restoring.await())
            assertEquals("""{"sesion":"nueva"}""", file.plain)
            assertEquals(deletesBefore, file.deletes)
        }

    @Test
    fun `salir con la lectura colgada y luego entrar no deja que la lectura tardia borre la sesion nueva`() =
        runTest {
            val file = BlockingFile()
            val store = SupabaseSessionStore(backend(file), clock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()
            settle { file.started.count == 0L }

            val out = async { store.signOut() }
            advanceTimeBy(RESTORE_TIMEOUT_MILLIS + 1)
            settle { out.isCompleted }
            assertEquals(SessionState.SignedOut, store.state.value)

            // Con la lectura aún colgada, entrar no puede escribir nada: falla en tiempo acotado.
            val early = async { store.signInWithGoogle("id", "nonce", termsPending = false) }
            advanceTimeBy(RESTORE_TIMEOUT_MILLIS + 1)
            settle { early.isCompleted }
            assertEquals(SignInResult.Failed, early.await())
            assertEquals(0, file.writes)

            // La lectura despierta; solo entonces se puede entrar, y la sesión nueva sobrevive.
            file.release.countDown()
            settle { file.readFinished.count == 0L }
            server.enqueue(tokens("acceso-nuevo"))
            val late = async { store.signInWithGoogle("id", "nonce", termsPending = false) }
            settle { late.isCompleted }

            assertEquals(SignInResult.Success, late.await())
            assertNotNull(file.plain)
            assertEquals("acceso-nuevo", store.accessToken())
            assertEquals(SessionState.SignedIn("user-1"), store.state.value)
        }
}
