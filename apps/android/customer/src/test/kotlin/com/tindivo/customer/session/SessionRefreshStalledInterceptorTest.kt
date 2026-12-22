package com.tindivo.customer.session

import com.tindivo.core.network.BearerAuthInterceptor
import com.tindivo.core.network.SessionUnavailableException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * KT-5 con el almacén real: si el refresco de Auth no vuelve, retiene el candado del almacén; la petición siguiente, que
 * hacía cola en ese candado, falla al vencer su presupuesto en vez de quedarse esperando, y sin salir a la red.
 */
class SessionRefreshStalledInterceptorTest {
    // Red de seguridad: si la espera vuelve a quedar sin tope, la prueba falla en vez de colgar la corrida.
    @get:Rule
    val timeout: Timeout = Timeout(20, TimeUnit.SECONDS)

    private val server = MockWebServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @Before
    fun setUp() {
        server.start()
    }

    @After
    fun tearDown() {
        scope.cancel()
        server.close()
    }

    @Test
    fun `una segunda peticion con el refresco colgado falla al vencer el presupuesto y no sale a la red`() {
        val refreshStarted = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val backend =
            FakeBackend().apply {
                // Por vencer: el primer accessGrant() refresca bajo el candado, y ese refresco no vuelve.
                stored = testSnapshot("por-vencer", expiresIn = 30)
                refreshResult = {
                    refreshStarted.complete(Unit)
                    release.await()
                    testSnapshot("nuevo")
                }
            }
        val store = SupabaseSessionStore(backend, testClock, scope, Dispatchers.Unconfined)
        val client =
            OkHttpClient
                .Builder()
                .addInterceptor(BearerAuthInterceptor(server.url("/"), store, waitBudgetMillis = BUDGET))
                .build()
        val request = Request.Builder().url(server.url("/api/v1/customer/orders")).build()
        val first = thread { runCatching { client.newCall(request).execute().close() } }
        runBlocking { refreshStarted.await() }

        val start = System.nanoTime()
        val error = runCatching { client.newCall(request).execute().close() }.exceptionOrNull()
        val took = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)

        assertEquals(SessionUnavailableException::class.java, error?.javaClass)
        assertTrue("tardo $took ms", took < BUDGET + 2 * SLICE + MARGIN)
        assertEquals(0, server.requestCount)

        // Se suelta el refresco: el primer hilo (que esperaba el tramo NonCancellable) termina y no queda nada vivo.
        release.complete(Unit)
        first.join(10_000)
        assertFalse(first.isAlive)
    }

    private companion object {
        const val BUDGET = 300L
        const val SLICE = 250L
        const val MARGIN = 700L
    }
}
