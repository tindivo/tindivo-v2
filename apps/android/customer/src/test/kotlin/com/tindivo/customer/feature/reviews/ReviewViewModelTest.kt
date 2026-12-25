package com.tindivo.customer.feature.reviews

import com.tindivo.core.network.AccessTokenSource
import com.tindivo.core.network.BearerAuthInterceptor
import com.tindivo.core.network.ClientInfo
import com.tindivo.core.network.RetryInterceptor
import com.tindivo.core.network.ReviewRepository
import com.tindivo.core.network.SystemRepository
import com.tindivo.core.network.createOkHttpClient
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.config.ConfigState
import com.tindivo.customer.feature.checkout.sessionJwt
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.support.ReviewPromptStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.Collections
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import kotlin.coroutines.CoroutineContext

@OptIn(ExperimentalCoroutinesApi::class)
class ReviewViewModelTest {
    private val userId = "user-1"
    private val server = MockWebServer()
    private val dispatcher = UnconfinedTestDispatcher()
    private val store = FakeSessionStore()
    private lateinit var baseUrl: String
    private lateinit var configService: ConfigService
    private var latchIo: LatchIo? = null

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        server.start()
        baseUrl = server.url("/api/v1").toString().trimEnd('/')
        configService =
            ConfigService(SystemRepository(baseUrl, client(), dispatcher), "0.1.0", CoroutineScope(dispatcher))
    }

    @After
    fun tearDown() {
        server.close()
        // Un bloque de LatchIo que termine después de resetMain se reanudaría sobre un Main que ya no existe, y esa
        // excepción se le cuelga a la siguiente prueba.
        latchIo?.awaitIdle()
        Dispatchers.resetMain()
    }

    /** El token que la app tendría: el de la cuenta de la sesión en este instante; [gate] retiene la lectura. */
    private val tokens =
        object : AccessTokenSource {
            @Volatile var gate: CompletableDeferred<Unit>? = null

            override suspend fun accessToken(): String? {
                gate?.await()
                return (store.state.value as? SessionState.SignedIn)?.let { sessionJwt(it.userId) }
            }

            override suspend fun refresh(rejected: String): String? = refresh()

            override suspend fun refresh(): String? = accessToken()
        }

    private fun client() =
        createOkHttpClient(
            ClientInfo("customer", "0.1.0", "1"),
            retry = RetryInterceptor(sleeper = { _, _ -> }),
            auth = BearerAuthInterceptor(server.url("/"), tokens),
        )

    /** Un día después de la entrega del [PENDING] (2026-10-26T15:00Z): dentro de los 3 días de la pregunta. */
    private val now: Instant = Instant.parse("2026-10-27T15:00:00Z")
    private val promptStore = InMemoryReviewPromptStore()

    private fun viewModel(
        io: CoroutineDispatcher = dispatcher,
        memory: ReviewPromptMemory = ReviewPromptMemory(),
        marks: ReviewPromptStore = promptStore,
        at: Instant = now,
    ) = ReviewViewModel(
        ReviewRepository(baseUrl, client(), io),
        store,
        configService,
        memory,
        marks,
        Clock.fixed(at, ZoneOffset.UTC),
    )

    private fun ok(
        body: String,
        delayMillis: Long = 0,
    ) = MockResponse
        .Builder()
        .code(200)
        .addHeader("Content-Type", "application/json")
        .apply { if (delayMillis > 0) bodyDelay(delayMillis, TimeUnit.MILLISECONDS) }
        .body(body)
        .build()

    private fun problem(
        code: Int,
        slug: String,
        detail: String? = null,
        delayMillis: Long = 0,
    ) = MockResponse
        .Builder()
        .code(code)
        .addHeader("Content-Type", "application/problem+json")
        .apply { if (delayMillis > 0) bodyDelay(delayMillis, TimeUnit.MILLISECONDS) }
        .body(
            "{\"type\":\"about:blank\",\"title\":\"x\",\"status\":$code,\"code\":\"$slug\"" +
                (detail?.let { ",\"detail\":\"$it\"" } ?: "") + "}",
        ).build()

    private fun noContent() = MockResponse.Builder().code(204).build()

    /** Encola el pendiente, crea el ViewModel y espera a que lo tenga (la respuesta tiene que estar antes). */
    private suspend fun pendingViewModel(io: CoroutineDispatcher = dispatcher): ReviewViewModel {
        server.enqueue(ok(PENDING))
        val viewModel = viewModel(io)
        viewModel.state.first { it.pending != null }
        return viewModel
    }

    /** Con el pendiente cargado y una nota puesta; deja encolada la respuesta del envío. */
    private suspend fun readyToSend(
        rating: Int = 4,
        delayMillis: Long = 0,
        io: CoroutineDispatcher = dispatcher,
    ): ReviewViewModel {
        val viewModel = pendingViewModel(io)
        viewModel.openForm()
        viewModel.onRating(rating)
        server.enqueue(ok(CREATED, delayMillis))
        return viewModel
    }

    @Test
    fun `con sesion y un pendiente lo deja listo sin abrir nada si nadie pidio la pregunta`() =
        runTest {
            val state = pendingViewModel().state.value

            assertEquals(ORDER_ID, state.pending?.orderId)
            assertEquals(
                listOf(ReviewTagUi("rapido", "Llegó rápido"), ReviewTagUi("otro", "Otro")),
                state.pending?.tags,
            )
            assertEquals(ReviewStep.Hidden, state.step)
            assertEquals("/api/v1/customer/reviews/pending", server.takeRequest().url.encodedPath)
        }

    @Test
    fun `la pregunta sale sola una vez si hay pendiente y se pidio`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.enableAutoPrompt()

            assertEquals(ReviewStep.Prompt, viewModel.state.value.step)

            server.enqueue(noContent())
            viewModel.dismiss()
            viewModel.enableAutoPrompt()
            assertEquals(ReviewStep.Hidden, viewModel.state.value.step)
        }

    @Test
    fun `una pregunta ya hecha en otra pantalla de la sesion no se repite`() =
        runTest {
            val memory = ReviewPromptMemory()
            server.enqueue(ok(PENDING))
            val home = viewModel(memory = memory)
            home.state.first { it.pending != null }
            home.enableAutoPrompt()
            assertEquals(ReviewStep.Prompt, home.state.value.step)

            server.enqueue(ok(PENDING))
            val history = viewModel(memory = memory)
            history.state.first { it.pending != null }
            history.enableAutoPrompt()

            assertEquals(ReviewStep.Hidden, history.state.value.step)
        }

    @Test
    fun `si el historial recarga con un pedido activo la pregunta se retira y puede volver a salir`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.enableAutoPrompt()
            assertEquals(ReviewStep.Prompt, viewModel.state.value.step)

            viewModel.disableAutoPrompt()
            assertEquals(ReviewStep.Hidden, viewModel.state.value.step)
            viewModel.enableAutoPrompt()
            assertEquals(ReviewStep.Prompt, viewModel.state.value.step)
        }

    @Test
    fun `sin pendiente no se abre nada`() =
        runTest {
            server.enqueue(ok("{\"data\":null}"))
            val viewModel = viewModel()
            viewModel.enableAutoPrompt()

            assertEquals(1, server.requestCount)
            assertNull(viewModel.state.value.pending)
            assertEquals(ReviewStep.Hidden, viewModel.state.value.step)
        }

    @Test
    fun `sin sesion no se consulta nada`() =
        runTest {
            store.signOut()
            val viewModel = viewModel()
            viewModel.enableAutoPrompt()

            assertEquals(0, server.requestCount)
            assertEquals(ReviewUiState(), viewModel.state.value)
        }

    @Test
    fun `un fallo al consultar se calla`() =
        runTest {
            server.enqueue(problem(500, "internal_error"))
            val viewModel = viewModel()
            viewModel.enableAutoPrompt()

            assertEquals(ReviewUiState(), viewModel.state.value)
        }

    @Test
    fun `un 426 al consultar avisa que hay que actualizar`() =
        runTest {
            server.enqueue(
                MockResponse
                    .Builder()
                    .code(426)
                    .addHeader("Content-Type", "application/problem+json")
                    .addHeader("x-tindivo-min-version", "9.9.9")
                    .body(
                        "{\"type\":\"about:blank\",\"title\":\"x\",\"status\":426,\"code\":\"client_upgrade_required\"}",
                    ).build(),
            )
            viewModel()

            assertTrue(configService.state.value is ConfigState.UpgradeRequired)
        }

    @Test
    fun `cerrar la sesion borra la resena pendiente`() =
        runTest {
            val viewModel = pendingViewModel()

            store.signOut()

            assertEquals(ReviewUiState(), viewModel.state.value)
        }

    @Test
    fun `tocar una estrella de la pregunta abre el detalle con la nota puesta`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.enableAutoPrompt()

            viewModel.onRating(4)

            assertEquals(ReviewStep.Form, viewModel.state.value.step)
            assertEquals(4, viewModel.state.value.rating)
        }

    @Test
    fun `una nota fuera de 1 a 5 se ignora y sin nota no se envia`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.openForm()

            viewModel.onRating(0)
            viewModel.onRating(6)
            viewModel.submit()

            assertEquals(0, viewModel.state.value.rating)
            assertFalse(viewModel.state.value.canSubmit)
            assertEquals(1, server.requestCount)
        }

    @Test
    fun `enviar manda la nota, las etiquetas marcadas y el comentario recortado, y cierra`() =
        runTest {
            val viewModel = readyToSend(rating = 5)
            viewModel.onRating(4)
            viewModel.onTag("rapido")
            viewModel.onTag("otro")
            viewModel.onTag("otro")
            viewModel.onComment("  Rico  ")

            viewModel.submit()

            assertEquals(ReviewStep.Thanks, viewModel.state.value.step)
            server.takeRequest()
            val request = server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/api/v1/customer/orders/$ORDER_ID/review", request.url.encodedPath)
            val body = request.body?.utf8().orEmpty()
            assertTrue(body, body.contains("\"rating\":4"))
            assertTrue(body, body.contains("\"tags\":[\"rapido\"]"))
            assertTrue(body, body.contains("\"comment\":\"Rico\""))
        }

    @Test
    fun `un comentario en blanco no se envia`() =
        runTest {
            val viewModel = readyToSend()
            viewModel.onComment("   ")

            viewModel.submit()

            server.takeRequest()
            val body =
                server
                    .takeRequest()
                    .body
                    ?.utf8()
                    .orEmpty()
            assertFalse(body, body.contains("\"comment\":\""))
        }

    @Test
    fun `el comentario se recorta a 400 caracteres`() =
        runTest {
            val viewModel = pendingViewModel()

            viewModel.onComment("a".repeat(MAX_REVIEW_COMMENT + 50))

            assertEquals(MAX_REVIEW_COMMENT, viewModel.state.value.comment.length)
        }

    @Test
    fun `si falla el envio deja el detalle abierto con el mensaje del servidor`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.openForm()
            viewModel.onRating(3)
            server.enqueue(problem(409, "conflict", "Ya calificaste este pedido"))

            viewModel.submit()

            val state = viewModel.state.value
            assertEquals(ReviewStep.Form, state.step)
            assertFalse(state.submitting)
            assertEquals(ReviewSubmitError("Ya calificaste este pedido"), state.error)
            assertEquals(3, state.rating)
        }

    @Test
    fun `si falla el envio sin explicacion el error no trae detalle y se puede reintentar`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.openForm()
            viewModel.onRating(2)
            server.enqueue(problem(500, "internal_error"))
            viewModel.submit()
            assertEquals(ReviewSubmitError(null), viewModel.state.value.error)

            server.enqueue(ok(CREATED))
            viewModel.submit()

            assertEquals(ReviewStep.Thanks, viewModel.state.value.step)
            assertNull(viewModel.state.value.error)
        }

    @Test
    fun `un doble toque en Enviar manda una sola resena`() =
        runTest {
            val viewModel = readyToSend(delayMillis = 400, io = Dispatchers.IO)

            viewModel.submit()
            viewModel.submit()
            assertTrue(viewModel.state.value.submitting)
            viewModel.state.first { !it.submitting }

            assertEquals(2, server.requestCount)
            assertEquals(ReviewStep.Thanks, viewModel.state.value.step)
        }

    @Test
    fun `Ahora no cierra al instante, avisa al servidor y conserva el pedido para Calificar`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.enableAutoPrompt()
            server.enqueue(noContent())

            viewModel.dismiss()

            assertEquals(ReviewStep.Hidden, viewModel.state.value.step)
            assertEquals(
                ORDER_ID,
                viewModel.state.value.pending
                    ?.orderId,
            )
            server.takeRequest()
            val request = server.takeRequest()
            assertEquals("/api/v1/customer/orders/$ORDER_ID/review/dismiss", request.url.encodedPath)
        }

    @Test
    fun `si falla el aviso del descarte se ignora`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.enableAutoPrompt()
            server.enqueue(problem(500, "internal_error"))

            viewModel.dismiss()

            assertEquals(ReviewStep.Hidden, viewModel.state.value.step)
            assertNull(viewModel.state.value.error)
        }

    @Test
    fun `mientras envia no se puede cerrar ni cambiar lo escrito`() =
        runTest {
            val viewModel = readyToSend(delayMillis = 400, io = Dispatchers.IO)
            viewModel.submit()

            viewModel.dismiss()
            viewModel.onComment("tarde")
            viewModel.onRating(1)

            val during = viewModel.state.value
            assertTrue(during.submitting)
            assertEquals(ReviewStep.Form, during.step)
            assertEquals("", during.comment)
            assertEquals(4, during.rating)
            viewModel.state.first { !it.submitting }
            assertEquals(2, server.requestCount)
        }

    @Test
    fun `Calificar abre el detalle sin nota y salir de la sesion lo cierra`() =
        runTest {
            val viewModel = pendingViewModel()

            viewModel.openForm()

            assertEquals(ReviewStep.Form, viewModel.state.value.step)
            assertEquals(0, viewModel.state.value.rating)
            store.signOut()
            assertEquals(SessionState.SignedOut, store.state.value)
            assertEquals(ReviewStep.Hidden, viewModel.state.value.step)
        }

    @Test
    fun `si la sesion pasa de una cuenta a otra y la carga falla, no queda nada de la primera`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.enableAutoPrompt()
            server.enqueue(problem(500, "internal_error"))

            switchToAccountB()

            assertEquals(ReviewUiState(), viewModel.state.value)
        }

    @Test
    fun `la consulta de una cuenta que se fue no publica nada aunque llegue despues del cambio`() =
        runTest {
            server.enqueue(ok(PENDING, delayMillis = 400))
            val viewModel = viewModel(Dispatchers.IO)
            viewModel.enableAutoPrompt()
            val seen = backgroundScope.collectStates(viewModel)
            server.takeRequest()
            server.enqueue(ok(PENDING_B))

            switchToAccountB()
            viewModel.state.first { it.pending != null }
            letLateResponsesArrive()

            assertTrue(seen.toString(), seen.none { it.pending?.orderId == ORDER_ID })
            val prompts = seen.filter { it.step == ReviewStep.Prompt }
            assertTrue(seen.toString(), prompts.all { it.pending?.orderId == ORDER_B_ID })
            val state = viewModel.state.value
            assertEquals(ORDER_B_ID, state.pending?.orderId)
        }

    @Test
    fun `la consulta de una cuenta que cerro sesion no publica nada aunque llegue despues`() =
        runTest {
            server.enqueue(ok(PENDING, delayMillis = 400))
            val viewModel = viewModel(Dispatchers.IO)
            viewModel.enableAutoPrompt()
            val seen = backgroundScope.collectStates(viewModel)
            server.takeRequest()

            store.signOut()
            letLateResponsesArrive()

            assertTrue(seen.toString(), seen.all { it == ReviewUiState() })
            assertEquals(ReviewUiState(), viewModel.state.value)
        }

    @Test
    fun `un envio de una cuenta que se fue no publica su exito sobre la siguiente`() =
        runTest {
            val viewModel = readyToSend(delayMillis = 400, io = Dispatchers.IO)
            viewModel.submit()
            val seen = backgroundScope.collectStates(viewModel)
            server.takeRequest()
            server.takeRequest()
            server.enqueue(ok(PENDING_B))

            switchToAccountB()
            viewModel.state.first { it.pending != null }
            letLateResponsesArrive()

            assertNextAccountUntouched(viewModel, seen)
        }

    @Test
    fun `un envio de una cuenta que se fue no publica su fallo sobre la siguiente`() =
        runTest {
            val viewModel = pendingViewModel(Dispatchers.IO)
            viewModel.openForm()
            viewModel.onRating(4)
            server.enqueue(problem(409, "conflict", "Ya calificaste este pedido", delayMillis = 400))
            viewModel.submit()
            val seen = backgroundScope.collectStates(viewModel)
            server.takeRequest()
            server.takeRequest()
            server.enqueue(ok(PENDING_B))

            switchToAccountB()
            viewModel.state.first { it.pending != null }
            letLateResponsesArrive()

            assertNextAccountUntouched(viewModel, seen)
        }

    @Test
    fun `Ahora no de una cuenta que se fue no manda nada con el token de la siguiente`() =
        runTest {
            val viewModel = pendingViewModel(Dispatchers.IO)
            viewModel.enableAutoPrompt()
            server.takeRequest()
            val gate = CompletableDeferred<Unit>()
            tokens.gate = gate
            server.enqueue(ok(PENDING_B))

            viewModel.dismiss()
            switchToAccountB()
            gate.complete(Unit)
            viewModel.state.first { it.pending?.orderId == ORDER_B_ID }
            letLateResponsesArrive()

            assertEquals(2, server.requestCount)
            assertEquals("/api/v1/customer/reviews/pending", server.takeRequest().url.encodedPath)
            assertEquals(
                ORDER_B_ID,
                viewModel.state.value.pending
                    ?.orderId,
            )
        }

    /**
     * Un `io` que avisa cuando termina cada bloque. Con el Main de la prueba en un `StandardTestDispatcher`, al bajar
     * el cerrojo la respuesta ya completó y la reanudación del ViewModel está ENCOLADA en Main, sin ejecutarse: es el
     * momento exacto en que el vector de CAX-001 puede intercalar un cambio de sesión.
     */
    private class LatchIo : CoroutineDispatcher() {
        @Volatile private var latch = CountDownLatch(1)
        private val lock = ReentrantLock()
        private val idle = lock.newCondition()
        private var inFlight = 0

        fun arm() {
            latch = CountDownLatch(1)
        }

        fun awaitDone() = assertTrue("la llamada no terminó", latch.await(5, TimeUnit.SECONDS))

        /** Espera a que no quede ningún bloque en un hilo real. */
        fun awaitIdle() {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            lock.withLock {
                while (inFlight > 0) {
                    val left = deadline - System.nanoTime()
                    assertTrue("una llamada no terminó", left > 0)
                    idle.awaitNanos(left)
                }
            }
        }

        override fun dispatch(
            context: CoroutineContext,
            block: Runnable,
        ) {
            val current = latch
            lock.withLock { inFlight++ }
            Dispatchers.IO.dispatch(context) {
                try {
                    block.run()
                    current.countDown()
                } finally {
                    lock.withLock {
                        inFlight--
                        idle.signalAll()
                    }
                }
            }
        }
    }

    /** Con Main controlado: crea el ViewModel de A y deja su consulta terminada con la reanudación pendiente. */
    private fun controlledMain(body: suspend TestScope.(LatchIo) -> Unit) {
        Dispatchers.setMain(StandardTestDispatcher())
        runTest {
            val io = LatchIo().also { latchIo = it }
            body(this, io)
        }
    }

    /** Lo que publica el ViewModel desde AHORA (el primer valor es el estado vigente, que se descarta). */
    private fun TestScope.publicationsFromNow(viewModel: ReviewViewModel): List<ReviewUiState> {
        val seen = Collections.synchronizedList(mutableListOf<ReviewUiState>())
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { viewModel.state.collect { seen += it } }
        return seen
    }

    @Test
    fun `la consulta de A ya terminada no publica si la sesion pasa a B antes que el colector`() =
        controlledMain { io ->
            server.enqueue(ok(PENDING))
            server.enqueue(ok(PENDING_B))
            val viewModel = viewModel(io)
            runCurrent()
            io.awaitDone()

            switchToAccountB()
            val seen = publicationsFromNow(viewModel)
            advanceUntilIdle()

            assertTrue(seen.toString(), seen.drop(1).none { it.pending?.orderId == ORDER_ID })
        }

    @Test
    fun `la consulta de A ya terminada no publica si la sesion se cierra antes que el colector`() =
        controlledMain { io ->
            server.enqueue(ok(PENDING))
            val viewModel = viewModel(io)
            runCurrent()
            io.awaitDone()

            store.signOut()
            val seen = publicationsFromNow(viewModel)
            advanceUntilIdle()

            assertTrue(seen.toString(), seen.none { it.pending != null })
            assertEquals(ReviewUiState(), viewModel.state.value)
        }

    @Test
    fun `el fallo del envio de A ya terminado no se publica si la sesion pasa a B antes que el colector`() =
        controlledMain { io ->
            val viewModel = openedFormOfA(io)
            server.enqueue(problem(409, "conflict", "Ya calificaste este pedido"))
            server.enqueue(ok(PENDING_B))
            io.arm()
            viewModel.submit()
            runCurrent()
            io.awaitDone()

            switchToAccountB()
            val seen = publicationsFromNow(viewModel)
            advanceUntilIdle()

            assertTrue(seen.toString(), seen.drop(1).none { it.error != null || it.pending?.orderId == ORDER_ID })
        }

    @Test
    fun `el exito del envio de A ya terminado no se publica si la sesion pasa a B antes que el colector`() =
        controlledMain { io ->
            val viewModel = openedFormOfA(io)
            server.enqueue(ok(CREATED))
            server.enqueue(ok(PENDING_B))
            io.arm()
            viewModel.submit()
            runCurrent()
            io.awaitDone()

            switchToAccountB()
            val seen = publicationsFromNow(viewModel)
            advanceUntilIdle()

            assertTrue(seen.toString(), seen.drop(1).none { it.error != null || it.pending?.orderId == ORDER_ID })
        }

    /** A con el pendiente cargado, el detalle abierto y la nota puesta; deja el cerrojo armado para el envío. */
    private suspend fun TestScope.openedFormOfA(io: LatchIo): ReviewViewModel {
        server.enqueue(ok(PENDING))
        val viewModel = viewModel(io)
        runCurrent()
        io.awaitDone()
        runCurrent()
        assertEquals(
            ORDER_ID,
            viewModel.state.value.pending
                ?.orderId,
        )
        viewModel.openForm()
        viewModel.onRating(4)
        return viewModel
    }

    private fun assertNextAccountUntouched(
        viewModel: ReviewViewModel,
        seen: List<ReviewUiState>,
    ) {
        val state = viewModel.state.value
        assertFalse(state.submitting)
        assertEquals(ORDER_B_ID, state.pending?.orderId)
        assertEquals(ReviewStep.Hidden, state.step)
        assertEquals(0, state.rating)
        assertNull(state.error)
        // Ninguna emisión después del cambio trae el error ni el cierre del envío de A.
        val afterSwitch = seen.dropWhile { it.pending?.orderId != ORDER_B_ID }
        assertTrue(seen.toString(), afterSwitch.all { it.pending?.orderId == ORDER_B_ID && it.error == null })
    }

    private fun CoroutineScope.collectStates(viewModel: ReviewViewModel): List<ReviewUiState> {
        val seen = Collections.synchronizedList(mutableListOf<ReviewUiState>())
        launch(Dispatchers.Unconfined) { viewModel.state.toList(seen) }
        return seen
    }

    /** Las respuestas demoradas de la cuenta que se fue (400 ms) llegan de verdad antes de comprobar. */
    private suspend fun letLateResponsesArrive() = withContext(Dispatchers.Default) { delay(900) }

    @Test
    fun `la pregunta vuelve a salir para la cuenta nueva aunque ya saliera para la anterior`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.enableAutoPrompt()
            assertEquals(ReviewStep.Prompt, viewModel.state.value.step)
            server.enqueue(ok(PENDING_B))

            switchToAccountB()

            assertEquals(ReviewStep.Prompt, viewModel.state.value.step)
            assertEquals(
                ORDER_B_ID,
                viewModel.state.value.pending
                    ?.orderId,
            )
        }

    private suspend fun switchToAccountB() {
        store.signInUserId = "user-2"
        store.signInWithGoogle("token", "nonce", termsPending = false)
    }

    @Test
    fun `la cuenta cambia a mitad de la peticion, el resultado tardio se descarta`() =
        controlledMain { io ->
            server.enqueue(ok(PENDING))
            server.enqueue(ok(PENDING_B))
            val viewModel = viewModel(io)
            runCurrent()
            io.awaitDone()

            // La consulta de A ya termino y su reanudacion espera en Main: la sesion pasa a B antes que el colector.
            switchToAccountB()
            val seen = publicationsFromNow(viewModel)
            advanceUntilIdle()

            assertNull(seen.toString(), seen.first().pending)
            assertTrue(seen.toString(), seen.drop(1).none { it.pending?.orderId == ORDER_ID })
        }

    // ---- Una pregunta por sesión, solo el pedido más reciente y no uno viejo (CA2.1 a CA2.7) ----

    private fun pendingDeliveredAt(deliveredAt: String) = PENDING.replace("2026-10-26T15:00:00.000Z", deliveredAt)

    @Test
    fun `CA2_1 dos pantallas con la misma compuerta no preguntan dos pedidos distintos`() =
        runTest {
            val memory = ReviewPromptMemory()
            server.enqueue(ok(PENDING))
            val home = viewModel(memory = memory)
            home.state.first { it.pending != null }
            home.enableAutoPrompt()
            server.enqueue(ok(PENDING_B))
            val history = viewModel(memory = memory)
            history.state.first { it.pending != null }
            history.enableAutoPrompt()

            assertEquals(ReviewStep.Prompt, home.state.value.step)
            assertEquals(ReviewStep.Hidden, history.state.value.step)
        }

    @Test
    fun `CA2_2 tras Ahora no una pantalla creada despues no vuelve a preguntar`() =
        runTest {
            val memory = ReviewPromptMemory()
            server.enqueue(ok(PENDING))
            val home = viewModel(memory = memory)
            home.state.first { it.pending != null }
            home.enableAutoPrompt()
            server.enqueue(noContent())
            home.dismiss()

            server.enqueue(ok(PENDING_B))
            val third = viewModel(memory = memory)
            third.state.first { it.pending != null }
            third.enableAutoPrompt()

            assertEquals(ReviewStep.Hidden, third.state.value.step)
        }

    @Test
    fun `CA2_3 una entrega de hace 4 dias no pregunta sola y de hace 2 si`() =
        runTest {
            server.enqueue(ok(PENDING))
            val old = viewModel(at = Instant.parse("2026-10-30T15:00:00Z"))
            old.state.first { it.pending != null }
            old.enableAutoPrompt()
            assertEquals(ReviewStep.Hidden, old.state.value.step)
            assertNotNull(old.state.value.pending)
            old.openForm()
            assertEquals(ReviewStep.Form, old.state.value.step)

            server.enqueue(ok(PENDING))
            val recent = viewModel(at = Instant.parse("2026-10-28T15:00:00Z"))
            recent.state.first { it.pending != null }
            recent.enableAutoPrompt()
            assertEquals(ReviewStep.Prompt, recent.state.value.step)
        }

    @Test
    fun `CA2_4 solo pregunta por un pedido entregado despues de la ultima respuesta de esa cuenta`() =
        runTest {
            val mark = Instant.parse("2026-12-01T10:00:00Z")
            val at = Instant.parse("2026-12-02T10:00:00Z")

            server.enqueue(ok(pendingDeliveredAt("2026-11-30T15:00:00.000Z")))
            val older = viewModel(marks = InMemoryReviewPromptStore(userId, mark), at = at)
            older.state.first { it.pending != null }
            older.enableAutoPrompt()
            assertEquals(ReviewStep.Hidden, older.state.value.step)

            server.enqueue(ok(pendingDeliveredAt("2026-12-01T15:00:00.000Z")))
            val newer = viewModel(marks = InMemoryReviewPromptStore(userId, mark), at = at)
            newer.state.first { it.pending != null }
            newer.enableAutoPrompt()
            assertEquals(ReviewStep.Prompt, newer.state.value.step)

            server.enqueue(ok(pendingDeliveredAt("2026-11-30T15:00:00.000Z")))
            val otherAccount = viewModel(marks = InMemoryReviewPromptStore("otra-cuenta", mark), at = at)
            otherAccount.state.first { it.pending != null }
            otherAccount.enableAutoPrompt()
            assertEquals(ReviewStep.Prompt, otherAccount.state.value.step)
        }

    @Test
    fun `CA2_5 Ahora no tras la pregunta avisa al servidor una vez y anota la marca una vez`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.enableAutoPrompt()
            server.enqueue(noContent())

            viewModel.dismiss()

            assertEquals(1, promptStore.marks)
            assertEquals(Instant.parse("2026-10-26T15:00:00Z"), promptStore.lastAnswered(userId))
            server.takeRequest()
            assertEquals(
                "/api/v1/customer/orders/$ORDER_ID/review/dismiss",
                server.takeRequest().url.encodedPath,
            )
            assertEquals(2, server.requestCount)
        }

    @Test
    fun `CA2_6 enviar bien muestra el gracias con el pedido y cerrarlo deja todo limpio`() =
        runTest {
            val viewModel = readyToSend()

            viewModel.submit()

            assertEquals(ReviewStep.Thanks, viewModel.state.value.step)
            assertNotNull(viewModel.state.value.pending)
            assertEquals(1, promptStore.marks)
            viewModel.closeThanks()
            assertEquals(ReviewUiState(), viewModel.state.value)
        }

    @Test
    fun `CA2_6 si falla el envio sigue el detalle con el error y sin marca`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.openForm()
            viewModel.onRating(3)
            server.enqueue(problem(500, "internal_error"))

            viewModel.submit()

            assertEquals(ReviewStep.Form, viewModel.state.value.step)
            assertNotNull(viewModel.state.value.error)
            assertEquals(0, promptStore.marks)
        }

    @Test
    fun `CA2_7 retirar la pregunta sin que la persona haga nada devuelve la compuerta`() =
        runTest {
            val memory = ReviewPromptMemory()
            server.enqueue(ok(PENDING))
            val viewModel = viewModel(memory = memory)
            viewModel.state.first { it.pending != null }
            viewModel.enableAutoPrompt()
            assertEquals(ReviewStep.Prompt, viewModel.state.value.step)

            viewModel.disableAutoPrompt()

            assertEquals(ReviewStep.Hidden, viewModel.state.value.step)
            assertTrue(memory.tryClaim())
        }

    /** C2-006: la pregunta de A sale, A hace [answer] y la sesión pasa a B, con su propio pendiente reciente. */
    private fun noPromptForBAfterA(answer: (ReviewViewModel) -> Unit) =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.enableAutoPrompt()
            assertEquals(ReviewStep.Prompt, viewModel.state.value.step)
            answer(viewModel)

            server.enqueue(ok(PENDING_B))
            switchToAccountB()
            viewModel.state.first { it.pending?.orderId == ORDER_B_ID }

            assertEquals(ReviewStep.Hidden, viewModel.state.value.step)
        }

    @Test
    fun `C2-006 tras el Ahora no de A, la pregunta no vuelve a salir para B en este proceso`() =
        noPromptForBAfterA {
            server.enqueue(noContent())
            it.dismiss()
            // El aviso de A sale antes de cambiar de cuenta: la respuesta encolada es la suya.
            repeat(2) { server.takeRequest() }
        }

    @Test
    fun `C2-006 si A toco una estrella y se fue, la pregunta no vuelve a salir para B`() =
        noPromptForBAfterA { it.onRating(4) }

    @Test
    fun `C2-006 contestada por A, no sale en otra pantalla ni con B ni al volver A con un pedido posterior`() =
        runTest {
            val memory = ReviewPromptMemory()
            server.enqueue(ok(PENDING))
            val home = viewModel(memory = memory)
            home.state.first { it.pending != null }
            home.enableAutoPrompt()
            server.enqueue(noContent())
            home.dismiss()
            repeat(2) { server.takeRequest() }

            for (account in listOf("user-2", userId)) {
                // Consultan las pantallas que ya estaban y una nueva con la misma compuerta.
                val later = PENDING_B.replace("2026-10-26T15:00:00.000Z", "2026-10-27T10:00:00.000Z")
                repeat(3) { server.enqueue(ok(later)) }
                store.signInUserId = account
                store.signInWithGoogle("token", "nonce", termsPending = false)
                home.state.first { it.pending?.orderId == ORDER_B_ID }
                val other = viewModel(memory = memory)
                other.state.first { it.pending?.orderId == ORDER_B_ID }
                other.enableAutoPrompt()

                assertEquals(account, ReviewStep.Hidden, home.state.value.step)
                assertEquals(account, ReviewStep.Hidden, other.state.value.step)
                store.signOut()
            }
        }

    @Test
    fun `CA2_5 cerrar un detalle abierto con Calificar no avisa al servidor ni anota la marca`() =
        runTest {
            val viewModel = pendingViewModel()
            viewModel.openForm()
            viewModel.onRating(3)

            viewModel.dismiss()

            assertEquals(ReviewStep.Hidden, viewModel.state.value.step)
            // El pedido sigue pendiente: el botón «Calificar» no se quema por un cierre accidental.
            assertNotNull(viewModel.state.value.pending)
            assertEquals(0, promptStore.marks)
            assertEquals(1, server.requestCount)
        }

    /** La marca de la reseña cuya PRIMERA lectura se queda esperando hasta que la prueba la suelte con [answer]. */
    private class HeldMarks : ReviewPromptStore {
        private val first = CompletableDeferred<Instant?>()
        val reads = mutableListOf<String>()

        fun answer(value: Instant?) {
            first.complete(value)
        }

        override suspend fun lastAnswered(accountId: String): Instant? {
            reads += accountId
            return if (reads.size == 1) first.await() else null
        }

        override suspend fun markAnswered(
            accountId: String,
            deliveredAt: Instant,
        ) = Unit

        override suspend fun forgetAccount(accountId: String) = Unit
    }

    /** Cada publicación con la compuerta como estaba en ese instante (`true` = ya reclamada). */
    private fun TestScope.publicationsWithGate(
        viewModel: ReviewViewModel,
        memory: ReviewPromptMemory,
    ): List<Pair<ReviewUiState, Boolean>> {
        val seen = Collections.synchronizedList(mutableListOf<Pair<ReviewUiState, Boolean>>())
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            viewModel.state.collect {
                val free = memory.tryClaim()
                if (free) memory.release()
                seen += it to !free
            }
        }
        return seen
    }

    /**
     * C2-002: A con su pendiente y la pregunta pedida; la lectura de la marca de A se queda suspendida. La prueba la
     * suelta (su continuación queda ENCOLADA en Main) y, antes de que corra el colector de la sesión, hace [change].
     * Ni se publica la pregunta de A ni se reclama su compuerta.
     */
    private fun promptOfAAfter(change: suspend () -> Unit) =
        controlledMain { io ->
            val memory = ReviewPromptMemory()
            val marks = HeldMarks()
            server.enqueue(ok(PENDING))
            server.enqueue(ok(PENDING_B))
            server.enqueue(ok(PENDING))
            val viewModel = viewModel(io, memory = memory, marks = marks)
            runCurrent()
            io.awaitDone()
            runCurrent()
            assertEquals(
                ORDER_ID,
                viewModel.state.value.pending
                    ?.orderId,
            )
            viewModel.enableAutoPrompt()
            runCurrent()
            assertEquals(listOf(userId), marks.reads)

            val seen = publicationsWithGate(viewModel, memory)
            marks.answer(null)
            change()
            advanceUntilIdle()

            val promptsOfA =
                seen.filter { (state, claimed) ->
                    state.pending?.orderId == ORDER_ID && (state.step == ReviewStep.Prompt || claimed)
                }
            assertTrue(seen.toString(), promptsOfA.isEmpty())
            assertNotEquals(ReviewStep.Prompt to ORDER_ID, viewModel.state.value.let { it.step to it.pending?.orderId })
        }

    @Test
    fun `C2-002 la marca de A leida no publica la pregunta si la sesion se cierra antes que el colector`() =
        promptOfAAfter { store.signOut() }

    @Test
    fun `C2-002 la marca de A leida no publica la pregunta si la sesion pasa a B antes que el colector`() =
        promptOfAAfter { switchToAccountB() }

    @Test
    fun `C2-002 la marca de A leida no publica la pregunta tras A a B a A antes que el colector`() =
        promptOfAAfter {
            switchToAccountB()
            store.signInUserId = userId
            store.signInWithGoogle("token", "nonce", termsPending = false)
        }

    private companion object {
        val ORDER_ID: UUID = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01")
        val ORDER_B_ID: UUID = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a99")

        const val PENDING_B = """
            {"data":{"orderId":"5b2a737a-018f-4c2d-9a11-6f0d3c1e8a99","shortId":"WXYZ2345",
             "businessId":"6b2a737a-018f-4c2d-9a11-6f0d3c1e8a02","businessName":"Cevichería Luz","businessLogoUrl":null,
             "deliveredAt":"2026-10-26T15:00:00.000Z","closesAt":"2026-11-02T15:00:00.000Z",
             "tags":[{"id":"rapido","label":"Llegó rápido"}]}}
        """

        const val PENDING = """
            {"data":{"orderId":"5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01","shortId":"ABCD2345",
             "businessId":"6b2a737a-018f-4c2d-9a11-6f0d3c1e8a02","businessName":"Pollería Rosa","businessLogoUrl":null,
             "deliveredAt":"2026-10-26T15:00:00.000Z","closesAt":"2026-11-02T15:00:00.000Z",
             "tags":[{"id":"rapido","label":"Llegó rápido"},{"id":"otro","label":"Otro"}]}}
        """

        const val CREATED = """
            {"data":{"id":"7b2a737a-018f-4c2d-9a11-6f0d3c1e8a03","orderId":"5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01","rating":4}}
        """
    }
}
