package com.tindivo.customer.session

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/**
 * C3-R1-2 (B1): la pregunta a Auth por una cuenta. Los cuerpos son los que contestó GoTrue v2.192 en local a una cuenta
 * viva, una borrada, una viva con la sesión revocada y una con el token vencido.
 */
@OptIn(ExperimentalCoroutinesApi::class)
internal class AccountQuestionTest {
    private val server = MockWebServer()

    @Before
    fun setUp() {
        server.start()
    }

    @After
    fun tearDown() {
        server.close()
    }

    private suspend fun TestScope.ask(
        code: Int,
        body: String,
    ): AccountAnswer {
        server.enqueue(
            MockResponse
                .Builder()
                .code(code)
                .addHeader("Content-Type", "application/json")
                .body(body)
                .build(),
        )
        return backend().askAccount(testSnapshot("acceso"))
    }

    private fun TestScope.backend() =
        GoTrueAuthBackend(
            authUrl = server.url("/auth/v1/"),
            publishableKey = "clave",
            client = OkHttpClient.Builder().build(),
            file = InMemorySessionFile(),
            clock = testClock,
            io = StandardTestDispatcher(testScheduler),
        )

    private fun error(code: String) = """{"code":403,"error_code":"$code","msg":"x"}"""

    @Test
    fun `solo user_not_found prueba que la cuenta ya no existe`() =
        runTest {
            assertEquals(AccountAnswer.Gone, ask(403, error("user_not_found")))
            assertEquals(AccountAnswer.NotProven, ask(200, """{"id":"user-1"}"""))
            assertEquals(AccountAnswer.NotProven, ask(403, error("session_not_found")))
            assertEquals(AccountAnswer.NotProven, ask(403, error("bad_jwt")))
            assertEquals(AccountAnswer.NotProven, ask(403, "<html>user_not_found</html>"))
            assertEquals(AccountAnswer.NotProven, ask(401, error("user_not_found")))
            assertEquals(AccountAnswer.NotProven, ask(404, error("user_not_found")))
            assertEquals(AccountAnswer.NoAnswer, ask(500, error("user_not_found")))
            assertEquals(AccountAnswer.NoAnswer, ask(429, error("over_request_rate_limit")))
        }

    @Test
    fun `pregunta por la cuenta de ese token, y sin red no hay respuesta`() =
        runTest {
            ask(200, "{}")
            val request = server.takeRequest()
            assertEquals("GET", request.method)
            assertEquals("/auth/v1/user", request.url.encodedPath)
            assertEquals("Bearer acceso", request.headers["Authorization"])

            val offline = backend()
            server.close()
            assertEquals(AccountAnswer.NoAnswer, offline.askAccount(testSnapshot("acceso")))
        }

    @Test
    fun `la pregunta sigue sirviendo con la sesion cerrada, y no la hay para otra cuenta ni con el token vencido`() =
        runTest {
            val backend = FakeBackend().apply { stored = testSnapshot("t1") }
            val store = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()

            assertNull(store.accountQuestion("otra"))
            val question = store.accountQuestion("user-1")
            store.signOut()
            assertNull(store.accountQuestion("user-1"))
            assertNotNull(question)
            question?.ask()
            assertEquals(listOf("t1"), backend.askedWith)

            val old = FakeBackend().apply { stored = testSnapshot("t0", expiresIn = 0) }
            val late = SupabaseSessionStore(old, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()
            assertNull(late.accountQuestion("user-1"))
        }
}
