package com.tindivo.core.network

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * KT-5: las esperas de la sesión (`accessGrant()` y `gate.replacementFor`) tienen tope. Se prueban con una cadena falsa
 * (sin red) y una fuente que se cuelga: lo que importa es QUÉ sale (excepción, nunca un 401 ni una petición sin token) y
 * cuándo. El presupuesto de la llamada es de 300 ms; un tramo de espera, de 250 ms.
 */
class BearerAuthInterceptorSessionWaitTest {
    // Red de seguridad: si una espera vuelve a quedar sin tope, la prueba falla en vez de colgar la corrida.
    @get:Rule
    val timeout: Timeout = Timeout(10, TimeUnit.SECONDS)

    private val origin = "https://api.test/".toHttpUrl()
    private val never = CompletableDeferred<Nothing>()

    private class TrackedBody : ResponseBody() {
        var closed = false

        override fun contentType(): MediaType? = null

        override fun contentLength(): Long = 0

        override fun source(): BufferedSource = Buffer()

        override fun close() {
            closed = true
        }
    }

    private class Harness(
        val chain: Interceptor.Chain,
        val proceeded: AtomicInteger,
        val bodies: MutableList<TrackedBody>,
        val cancel: () -> Unit,
    )

    /** Cadena falsa: cada `proceed` cuenta y devuelve [codes] en orden; `call().isCanceled()` lo manda `cancel`. */
    private fun harness(vararg codes: Int): Harness {
        val url = checkNotNull(origin.resolve("/api/v1/customer/profile")) { "ruta de prueba invalida" }
        val request = Request.Builder().url(url).build()
        val proceeded = AtomicInteger()
        val bodies = mutableListOf<TrackedBody>()
        val flag = AtomicBoolean(false)
        val call =
            Proxy.newProxyInstance(javaClass.classLoader, arrayOf(Call::class.java)) { _, m, _ ->
                if (m.name == "isCanceled") flag.get() else throw UnsupportedOperationException(m.name)
            } as Call
        val chain =
            Proxy.newProxyInstance(javaClass.classLoader, arrayOf(Interceptor.Chain::class.java)) { _, m, args ->
                when (m.name) {
                    "request" -> {
                        request
                    }

                    "call" -> {
                        call
                    }

                    "proceed" -> {
                        val sent = checkNotNull(args) { "proceed sin argumentos" }[0] as Request
                        val body = TrackedBody().also { bodies += it }
                        Response
                            .Builder()
                            .request(sent)
                            .protocol(Protocol.HTTP_1_1)
                            .code(codes[minOf(proceeded.getAndIncrement(), codes.size - 1)])
                            .message("m")
                            .body(body)
                            .build()
                    }

                    else -> {
                        throw UnsupportedOperationException(m.name)
                    }
                }
            } as Interceptor.Chain
        return Harness(chain, proceeded, bodies) { flag.set(true) }
    }

    private class Source(
        private val grant: suspend () -> AccessGrant,
        private val replacement: suspend () -> String? = { null },
    ) : AccessTokenSource {
        val grants = AtomicInteger()

        override suspend fun accessGrant(): AccessGrant {
            grants.incrementAndGet()
            return grant()
        }

        override suspend fun accessToken(): String? = replacement()

        override suspend fun refresh(): String? = null

        override suspend fun refresh(rejected: String): String? = null
    }

    private fun interceptor(
        source: AccessTokenSource,
        budget: Long = BUDGET,
    ) = BearerAuthInterceptor(origin, source, waitBudgetMillis = budget)

    private fun granted() = AccessGrant("t1", onlyForTermsAcceptance = false)

    private fun elapsedMillis(block: () -> Unit): Long {
        val start = System.nanoTime()
        block()
        return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)
    }

    @Test
    fun `accessGrant que no vuelve lanza SessionUnavailableException y no sale a la red`() {
        val h = harness(200)
        val source = Source({ never.await() })
        var thrown: Throwable? = null

        val took = elapsedMillis { thrown = runCatching { interceptor(source).intercept(h.chain) }.exceptionOrNull() }

        assertEquals(SessionUnavailableException::class.java, thrown?.javaClass)
        assertTrue("tardo $took ms", took < BUDGET + 2 * SLICE + MARGIN)
        assertEquals(0, h.proceeded.get())
    }

    @Test
    fun `un 401 con replacementFor que no vuelve lanza SessionUnavailableException, cierra el 401 y no lo devuelve`() {
        val h = harness(401, 200)
        val source = Source({ granted() }, { never.await() })
        var result: Response? = null
        var thrown: Throwable? = null

        val took =
            elapsedMillis {
                thrown = runCatching { result = interceptor(source).intercept(h.chain) }.exceptionOrNull()
            }

        assertEquals(SessionUnavailableException::class.java, thrown?.javaClass)
        assertNull(result)
        assertEquals(1, h.proceeded.get())
        assertTrue("el 401 original debe quedar cerrado", h.bodies.single().closed)
        assertTrue("tardo $took ms", took < BUDGET + 2 * SLICE + MARGIN)
    }

    @Test
    fun `el presupuesto es uno solo para el permiso y para el reemplazo`() {
        // El permiso gasta 900 de 1000 ms; el reemplazo no vuelve. Con UN presupuesto, todo acaba cerca de 1000 ms; si
        // el plazo se reiniciara tras el permiso, tardaría 900 + 1000 = 1900 ms o más: queda muy por encima de la cota.
        val h = harness(401, 200)
        val source = Source({ delay(900).let { granted() } }, { never.await() })
        var thrown: Throwable? = null

        val took =
            elapsedMillis {
                thrown = runCatching { interceptor(source, budget = 1_000).intercept(h.chain) }.exceptionOrNull()
            }

        assertEquals(SessionUnavailableException::class.java, thrown?.javaClass)
        assertEquals(1, h.proceeded.get())
        assertTrue("tardo $took ms", took < 1_000 + 2 * SLICE + 200)
    }

    @Test
    fun `cancelar la llamada a mitad de la espera suelta el hilo en menos de dos tramos`() {
        val h = harness(200)
        val waiting = CompletableDeferred<Unit>()
        val source = Source({ waiting.complete(Unit).let { never.await() } })
        var thrown: Throwable? = null
        // Otro hilo cancela la llamada cuando la espera ya empezó.
        val canceller =
            thread {
                runBlocking { waiting.await() }
                h.cancel()
            }

        val took =
            elapsedMillis {
                thrown = runCatching { interceptor(source, budget = 30_000).intercept(h.chain) }.exceptionOrNull()
            }
        canceller.join(5_000)

        assertTrue(thrown is IOException)
        assertNotEquals(SessionUnavailableException::class.java, thrown?.javaClass)
        assertEquals("Canceled", thrown?.message)
        assertTrue("tardo $took ms", took < 2 * SLICE + MARGIN)
        assertEquals(0, h.proceeded.get())
    }

    @Test
    fun `la espera no reinicia el trabajo, accessGrant se invoca una sola vez aunque pasen varios tramos`() {
        val h = harness(200)
        val source = Source({ delay(2 * SLICE + 100).let { granted() } })

        interceptor(source, budget = 30_000).intercept(h.chain).close()

        assertEquals(1, source.grants.get())
        assertEquals(1, h.proceeded.get())
    }

    @Test
    fun `un tramo NonCancellable que acaba tarde devuelve la espera al acabar, con SessionUnavailableException`() {
        val h = harness(200)
        val long = BUDGET + 200
        val source =
            Source({
                withContext(NonCancellable) {
                    delay(long)
                    granted()
                }
            })
        var thrown: Throwable? = null

        val took = elapsedMillis { thrown = runCatching { interceptor(source).intercept(h.chain) }.exceptionOrNull() }

        assertEquals(SessionUnavailableException::class.java, thrown?.javaClass)
        assertTrue("debia esperar a que acabe el tramo: $took ms", took >= long - 50)
        assertEquals(0, h.proceeded.get())
    }

    @Test
    fun `caso feliz sin cuelgue, manda el token y devuelve la respuesta`() {
        val h = harness(200)
        val source = Source({ granted() })

        val response = interceptor(source).intercept(h.chain)

        assertEquals(200, response.code)
        assertFalse(h.bodies.single().closed)
        assertEquals(1, h.proceeded.get())
        response.close()
    }

    private companion object {
        const val BUDGET = 300L
        const val SLICE = 250L
        const val MARGIN = 700L
    }
}
