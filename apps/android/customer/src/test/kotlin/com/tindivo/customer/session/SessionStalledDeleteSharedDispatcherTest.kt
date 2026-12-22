package com.tindivo.customer.session

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * CAX-001: el borrado (y la nota de cierre) que se cuelgan de verdad, con el [GoTrueAuthBackend] real, y el alcance y
 * la E/S compartiendo despachador (el peor caso: `withContext(io)` no cambia de hilo). El plazo de
 * [RESTORE_TIMEOUT_MILLIS] debe correr aunque la E/S bloquee: quien sale no se queda colgado, el cierre queda pendiente
 * y no se puede entrar mientras la E/S siga viva.
 *
 * Hilos reales y tiempo real (unos 15 s por prueba) a propósito: una E/S bloqueante que no suspende no se puede
 * simular con el reloj virtual, que no cuenta mientras un hilo está bloqueado.
 */
class SessionStalledDeleteSharedDispatcherTest {
    private val server = MockWebServer()
    private val clock = Clock.fixed(Instant.ofEpochSecond(1_000_000L), ZoneOffset.UTC)
    private val client =
        OkHttpClient
            .Builder()
            .followRedirects(false)
            .retryOnConnectionFailure(false)
            .build()

    /** Sin sesión guardada; su borrado o su nota (según el caso) se bloquean hasta [release]. */
    private class StallableFile(
        private val stallDelete: Boolean,
        private val stallMark: Boolean,
    ) : SessionFile {
        val stalled = CountDownLatch(1)
        val release = CountDownLatch(1)

        @Volatile
        var plain: String? = null

        @Volatile
        var writes = 0

        @Volatile
        var marked = false

        override fun read(): String? = null

        override fun write(plain: String) {
            writes++
            this.plain = plain
        }

        override fun delete() {
            if (!stallDelete) return
            stalled.countDown()
            release.await()
        }

        override fun markClosePending() {
            if (stallDelete && !stallMark) {
                marked = true
                return
            }
            if (!stallMark) return
            // El borrado falla de inmediato y la nota se cuelga: así se llega a la nota.
            stalled.countDown()
            release.await()
        }

        override fun closePending(): Boolean = marked
    }

    // Con `stallMark`, el borrado no se cuelga: lanza (y se reintenta) hasta que la nota se cuelga.
    private class FailingDeleteFile : SessionFile {
        val inner = StallableFile(stallDelete = false, stallMark = true)

        override fun read(): String? = null

        override fun write(plain: String) = inner.write(plain)

        override fun delete(): Unit = throw IOException("disco roto")

        override fun markClosePending() = inner.markClosePending()

        override fun closePending(): Boolean = inner.closePending()
    }

    @Before
    fun setUp() {
        server.start()
    }

    @After
    fun tearDown() {
        server.close()
    }

    private fun tokens() =
        MockResponse
            .Builder()
            .code(200)
            .addHeader("Content-Type", "application/json")
            .body(
                """{"access_token":"acceso","token_type":"bearer","expires_in":3600,""" +
                    """"refresh_token":"r","user":{"id":"user-1","email":"cliente@correo.pe"}}""",
            ).build()

    // El mismo despachador para el alcance y para la E/S, como el peor caso de la configuración real.
    private fun store(
        file: SessionFile,
        scope: CoroutineScope,
    ): SupabaseSessionStore {
        val backend = GoTrueAuthBackend(server.url("/auth/v1/"), "pk", client, file, clock, Dispatchers.IO)
        return SupabaseSessionStore(backend, clock, scope, publisher = Dispatchers.Unconfined)
    }

    private fun runStalled(
        file: SessionFile,
        stalled: CountDownLatch,
        release: CountDownLatch,
        writes: () -> Int,
    ) {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val callers = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            val store = store(file, scope)
            server.enqueue(tokens())
            // El cierre de sesión pide primero el logout a Auth; luego viene el borrado local, que es lo que se cuelga.
            server.enqueue(MockResponse.Builder().code(204).build())
            runBlocking {
                assertEquals(SignInResult.Success, store.signInWithGoogle("id", "nonce", termsPending = false))
                val writesBefore = writes()

                // En un alcance aparte: si el plazo no corre (rojo), `runBlocking` no debe quedarse esperando a quien cuelga.
                val out = callers.async { store.signOut() }
                assertTrue("la E/S nunca empezó", stalled.await(5, TimeUnit.SECONDS))

                // Con la E/S aún bloqueada, el plazo corre: signOut termina (con margen sobre los 15 s).
                val finished = withTimeoutOrNull(RESTORE_TIMEOUT_MILLIS * 2) { out.await() }
                assertNotNull("signOut sigue colgado con la E/S bloqueada", finished)
                assertEquals(SessionState.SignedOut, store.state.value)
                assertTrue("el cierre debe quedar pendiente", store.closePending.value)
                assertEquals(null, withTimeoutOrNull(RESTORE_TIMEOUT_MILLIS * 2) { store.accessToken() })

                // Y mientras la E/S siga viva, no se puede entrar (escribiría sobre algo que despierta tarde).
                val early =
                    withTimeoutOrNull(RESTORE_TIMEOUT_MILLIS * 2) { store.signInWithGoogle("id", "nonce", false) }
                assertEquals(SignInResult.Failed, early)
                assertEquals(writesBefore, writes())
            }
        } finally {
            release.countDown()
            callers.cancel()
            scope.cancel()
        }
    }

    @Test
    fun `un borrado bloqueado no retiene hilo ni candado mas alla del plazo con despachador compartido`() {
        val file = StallableFile(stallDelete = true, stallMark = false)
        runStalled(file, file.stalled, file.release) { file.writes }
    }

    @Test
    fun `una nota de cierre bloqueada no retiene hilo ni candado mas alla del plazo con despachador compartido`() {
        val file = FailingDeleteFile()
        runStalled(file, file.inner.stalled, file.inner.release) { file.inner.writes }
    }
}
