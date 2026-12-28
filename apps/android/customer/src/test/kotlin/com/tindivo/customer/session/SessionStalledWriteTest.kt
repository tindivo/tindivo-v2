package com.tindivo.customer.session

import com.google.crypto.tink.Aead
import com.google.crypto.tink.KeyTemplates
import com.google.crypto.tink.KeysetHandle
import com.google.crypto.tink.RegistryConfiguration
import com.google.crypto.tink.aead.AeadConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * C3-E-R1-02: una escritura de la sesión que no responde (al entrar, al confirmar los Términos o al refrescar) no deja
 * «Cerrar sesión» esperando. Se cierra, el cierre queda pendiente mientras el disco no conteste y, cuando la escritura
 * despierta, ni resucita esa sesión ni pisa la siguiente. Con hilos, el backend y el archivo cifrado reales.
 */
class SessionStalledWriteTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val server = MockWebServer()
    private val client =
        OkHttpClient
            .Builder()
            .followRedirects(false)
            .retryOnConnectionFailure(false)
            .build()
    private val app = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val callers = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile private var entering = "user-a"
    private lateinit var aead: Aead
    private lateinit var disk: StallingFile
    private val keysDestroyed = CountDownLatch(1)
    private lateinit var store: SupabaseSessionStore

    /** Dónde se queda parada la escritura: antes de tocar el archivo, o con la sesión ya escrita y la nota quitada. */
    private enum class Stall { Before, After }

    /** El archivo cifrado de verdad, al que se le para UNA escritura. */
    private class StallingFile(
        private val real: SessionFile,
    ) : SessionFile by real {
        @Volatile var stallNext: Stall? = null

        @Volatile var noteHangs = false
        val stalled = CountDownLatch(1)
        val release = CountDownLatch(1)
        val finished = CountDownLatch(1)

        override fun write(plain: String) = write(plain) { true }

        override fun write(
            plain: String,
            wanted: () -> Boolean,
        ) {
            val stall = stallNext
            stallNext = null
            if (stall == Stall.Before) hang()
            // En `After`, el peor disco: la escritura vieja termina entera, sin mirar si aún se quiere.
            if (stall == Stall.After) {
                hang()
                real.write(plain) { true }
            } else {
                real.write(plain, wanted)
            }
            if (stall != null) finished.countDown()
        }

        override fun markClosePending() {
            if (noteHangs) release.await()
            real.markClosePending()
        }

        private fun hang() {
            stalled.countDown()
            release.await()
        }
    }

    @Before
    fun setUp() {
        AeadConfig.register()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse =
                    if (request.url.encodedPath.endsWith("/token")) {
                        tokens(entering)
                    } else {
                        MockResponse.Builder().code(NO_CONTENT).build()
                    }
            }
        server.start()
        aead =
            KeysetHandle
                .generateNew(KeyTemplates.get("AES256_GCM"))
                .getPrimitive(RegistryConfiguration.get(), Aead::class.java)
    }

    @After
    fun tearDown() {
        if (::disk.isInitialized) disk.release.countDown()
        callers.cancel()
        app.cancel()
        server.close()
    }

    private val path get() = File(folder.root, "sesion.bin")

    private fun newProcess(file: SessionFile): SupabaseSessionStore {
        val backend = GoTrueAuthBackend(server.url("/auth/v1/"), "pk", client, file, testClock, Dispatchers.IO)
        return SupabaseSessionStore(backend, testClock, app, Dispatchers.Unconfined, stallCheckMillis = CHECK_MILLIS)
    }

    private fun start() {
        disk = StallingFile(EncryptedSessionFile(path, aead) { keysDestroyed.countDown() })
        store = newProcess(disk)
    }

    private fun tokens(user: String) =
        MockResponse
            .Builder()
            .code(200)
            .addHeader("Content-Type", "application/json")
            .body(
                """{"access_token":"acceso-$user","token_type":"bearer","expires_in":3600,""" +
                    """"refresh_token":"r-$user","user":{"id":"$user"}}""",
            ).build()

    private suspend fun enter(
        user: String,
        termsPending: Boolean = false,
    ): SignInResult {
        entering = user
        return store.signInWithGoogle("id", "nonce", termsPending)
    }

    private suspend fun <T> Deferred<T>.inTime(what: String): T =
        checkNotNull(withTimeoutOrNull(WAIT_MILLIS) { Result.success(await()) }) { what }.getOrThrow()

    /** Con [operation] parada en el disco: se cierra, y al despertar no vuelve nada ni se pisa a la cuenta siguiente. */
    private fun closesDuring(
        stall: Stall,
        signedIn: Boolean,
        termsPending: Boolean = false,
        operation: suspend () -> Unit,
    ) = runBlocking {
        start()
        if (signedIn) assertEquals(SignInResult.Success, enter("user-a", termsPending))
        disk.stallNext = stall
        val stuck = callers.async { runCatching { operation() } }
        assertTrue("la escritura nunca empezó", disk.stalled.await(WAIT_MILLIS, TimeUnit.MILLISECONDS))

        // `UNDISPATCHED`: el cierre ya empezó cuando quien lo pidió se va de la pantalla, y sigue.
        val out =
            callers.async(start = CoroutineStart.UNDISPATCHED) {
                if (signedIn) store.signOutIf("user-a") else store.signOut()
            }
        out.cancel()
        // Las dos cosas: el cierre sube `closePending` un instante antes de publicar «sin sesión».
        withTimeoutOrNull(WAIT_MILLIS) {
            while (!store.closePending.value || store.state.value != SessionState.SignedOut) delay(POLL_MILLIS)
        }

        assertTrue("el cierre queda pendiente, no en silencio", store.closePending.value)
        assertEquals(SessionState.SignedOut, store.state.value)
        assertNull(callers.async { store.accessToken() }.inTime("pedir el token se quedó esperando"))
        stuck.inTime("la operación parada nunca volvió")
        // Si el proceso muriera aquí, la nota ya está en disco: nada se restaura.
        assertTrue("sin nota durable", File(folder.root, "sesion.bin.closing").exists())
        // Ni la sesión de antes, ni su clave: cada barrera se intenta aunque la escritura siga viva.
        assertFalse("lo guardado antes sigue en disco", path.exists())
        assertEquals("la clave sigue viva", 0L, keysDestroyed.count)

        disk.release.countDown()
        assertTrue(disk.finished.await(WAIT_MILLIS, TimeUnit.MILLISECONDS))
        // B entra después (espera a que la escritura vieja termine de deshacerse) y se queda.
        assertEquals(SignInResult.Success, enter("user-b"))
        assertFalse(store.closePending.value)
        val next = newProcess(EncryptedSessionFile(path, aead, NoKeys))
        assertEquals("acceso-user-b", callers.async { next.accessToken() }.inTime("el reinicio no respondió"))
    }

    /** Lo mismo, pero nadie entra: tras despertar la escritura, un reinicio no encuentra la sesión cerrada. */
    private fun staysClosedAfterRestart(
        signedIn: Boolean,
        termsPending: Boolean = false,
        operation: suspend () -> Unit,
    ) = runBlocking {
        start()
        if (signedIn) assertEquals(SignInResult.Success, enter("user-a", termsPending))
        disk.stallNext = Stall.After
        callers.async { runCatching { operation() } }
        assertTrue(disk.stalled.await(WAIT_MILLIS, TimeUnit.MILLISECONDS))
        callers.async { store.signOut() }.inTime("«Cerrar sesión» se quedó esperando al disco")

        disk.release.countDown()
        assertTrue(disk.finished.await(WAIT_MILLIS, TimeUnit.MILLISECONDS))
        withTimeoutOrNull(WAIT_MILLIS) { while (path.exists()) delay(POLL_MILLIS) }

        assertFalse("la escritura tardía dejó la sesión en disco", path.exists())
        val next = newProcess(EncryptedSessionFile(path, aead, NoKeys))
        assertNull(callers.async { next.accessToken() }.inTime("el reinicio no respondió"))
        assertEquals(SessionState.SignedOut, next.state.value)
        assertTrue("«Reintentar» lo da por cerrado", store.retryClose())
    }

    @Test
    fun `parada al entrar, antes de escribir`() = closesDuring(Stall.Before, signedIn = false) { enter("user-a") }

    @Test
    fun `parada al entrar, que termina de escribir tarde`() =
        closesDuring(Stall.After, signedIn = false) { enter("user-a") }

    @Test
    fun `parada al refrescar, antes de escribir`() = closesDuring(Stall.Before, signedIn = true) { store.refresh() }

    @Test
    fun `parada al refrescar, que termina de escribir tarde`() =
        closesDuring(Stall.After, signedIn = true) { store.refresh() }

    @Test
    fun `parada al confirmar los Terminos, antes de escribir`() =
        closesDuring(Stall.Before, signedIn = true, termsPending = true) { store.confirmTerms("user-a") }

    @Test
    fun `parada al confirmar los Terminos, que termina de escribir tarde`() =
        closesDuring(Stall.After, signedIn = true, termsPending = true) { store.confirmTerms("user-a") }

    @Test
    fun `tras una aceptacion parada, un reinicio no encuentra la sesion`() =
        staysClosedAfterRestart(signedIn = true, termsPending = true) { store.confirmTerms("user-a") }

    @Test
    fun `tras una entrada parada, un reinicio no encuentra la sesion`() =
        staysClosedAfterRestart(signedIn = false) { enter("user-a") }

    @Test
    fun `tras un refresco parado, un reinicio no encuentra la sesion`() =
        staysClosedAfterRestart(signedIn = true) { store.refresh() }

    @Test
    fun `con la nota tambien colgada, la clave se destruye y lo guardado se borra sin esperarla`() =
        runBlocking {
            start()
            assertEquals(SignInResult.Success, enter("user-a"))
            disk.noteHangs = true
            disk.stallNext = Stall.Before
            callers.async { runCatching { store.refresh() } }
            assertTrue(disk.stalled.await(WAIT_MILLIS, TimeUnit.MILLISECONDS))
            callers.async { store.signOut() }

            assertTrue("la clave esperó a la nota", keysDestroyed.await(NOTE_FREE_MILLIS, TimeUnit.MILLISECONDS))
            withTimeoutOrNull(NOTE_FREE_MILLIS) { while (path.exists()) delay(POLL_MILLIS) }
            assertFalse("el borrado esperó a la nota", path.exists())
        }

    @Test
    fun `sin nadie que quiera salir, una escritura lenta se espera y vale`() =
        runBlocking {
            start()
            disk.stallNext = Stall.Before
            val entry = callers.async { enter("user-a") }
            assertTrue(disk.stalled.await(WAIT_MILLIS, TimeUnit.MILLISECONDS))

            assertNull(withTimeoutOrNull(CHECK_MILLIS * SLOW_FACTOR) { entry.await() })
            disk.release.countDown()

            assertEquals(SignInResult.Success, entry.inTime("la entrada nunca terminó"))
            assertEquals("acceso-user-a", store.accessToken())
        }

    @Test
    fun `cerrar la sesion de otra cuenta no corta la escritura de la que esta abierta`() =
        runBlocking {
            start()
            assertEquals(SignInResult.Success, enter("user-a"))
            disk.stallNext = Stall.Before
            val refresh =
                callers.async { store.refresh() }
            assertTrue(disk.stalled.await(WAIT_MILLIS, TimeUnit.MILLISECONDS))

            val other = callers.async { store.signOutIf("user-z") }
            assertNull(withTimeoutOrNull(CHECK_MILLIS * SLOW_FACTOR) { other.await() })
            disk.release.countDown()

            assertFalse(other.inTime("nunca contestó"))
            assertEquals("acceso-user-a", refresh.inTime("el refresco nunca terminó"))
            assertEquals(SessionState.SignedIn("user-a"), store.state.value)
        }

    private companion object {
        const val CHECK_MILLIS = 50L
        const val SLOW_FACTOR = 10
        const val WAIT_MILLIS = 10_000L

        // Menos que el límite de la nota colgada (15 s): si algo la espera, no llega.
        const val NOTE_FREE_MILLIS = 5_000L
        const val POLL_MILLIS = 5L
        const val NO_CONTENT = 204
    }
}
