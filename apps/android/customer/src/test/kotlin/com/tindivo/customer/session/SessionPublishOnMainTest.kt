package com.tindivo.customer.session

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * CAX-003 (Codex, ronda 3 de N6): abrir el sello de un dato de A y entregarlo no puede intercalarse con la publicación
 * de la sesión de B desde otro hilo. El almacén es el real ([createSupabaseSessionStore] con el Auth de verdad sobre un
 * servidor falso) y los hilos son reales: un hilo «principal» propio (`Dispatchers.Main` de la prueba) y otro que entra
 * con B.
 *
 * El orden que se fuerza: el colector (en el principal) abre el sello con A → se detiene en una barrera DESPUÉS de abrir
 * y ANTES de entregar → otro hilo entra con B → se suelta la barrera (cuando B terminó de entrar o, si B no puede
 * publicarse mientras el principal está ocupado, al agotarse la espera) → se entrega. En cada entrega se anota la
 * cuenta publicada en ese momento: ninguna entrega de A puede ocurrir con B ya publicada.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SessionPublishOnMainTest {
    private val server = MockWebServer()
    private val clock = Clock.fixed(Instant.ofEpochSecond(1_000_000L), ZoneOffset.UTC)
    private val mainExecutor: ExecutorService = Executors.newSingleThreadExecutor { Thread(it, "principal-de-prueba") }
    private val main = mainExecutor.asCoroutineDispatcher()
    private val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val uiScope = CoroutineScope(SupervisorJob() + main)

    @Before
    fun setUp() {
        Dispatchers.setMain(main)
        server.start()
    }

    @After
    fun tearDown() {
        uiScope.cancel()
        storeScope.cancel()
        server.close()
        Dispatchers.resetMain()
        main.close()
    }

    private fun signInResponse(userId: String) =
        MockResponse
            .Builder()
            .code(200)
            .addHeader("Content-Type", "application/json")
            .body(
                """{"access_token":"acceso-$userId","token_type":"bearer","expires_in":3600,""" +
                    """"refresh_token":"refresh-$userId","user":{"id":"$userId","email":"$userId@correo.pe"}}""",
            ).build()

    private fun store(): SessionStore =
        createSupabaseSessionStore(
            url = server.url("/").toString(),
            publishableKey = "clave",
            file = InMemorySessionFile(),
            clock = clock,
            scope = storeScope,
            io = Dispatchers.IO,
        )

    private fun signedInAsA(): SessionStore {
        server.enqueue(signInResponse(ACCOUNT_A))
        server.enqueue(signInResponse(ACCOUNT_B))
        val store = store()
        val result = runBlocking { store.signInWithGoogle("id-a", "nonce-a", termsPending = false) }
        assertEquals(SignInResult.Success, result)
        assertEquals(SessionState.SignedIn(ACCOUNT_A), store.state.value)
        return store
    }

    /** Entra B desde un hilo que no es el principal; [entered] baja cuando `signInWithGoogle` volvió. */
    private fun enterBFromAnotherThread(
        store: SessionStore,
        entered: CountDownLatch,
        result: AtomicReference<SignInResult>,
    ): Thread =
        Thread({
            result.set(runBlocking { store.signInWithGoogle("id-b", "nonce-b", termsPending = false) })
            entered.countDown()
        }, "entra-B").also { it.start() }

    private fun awaitUntil(
        what: String,
        condition: () -> Boolean,
    ) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS)
        while (!condition()) {
            check(System.nanoTime() < deadline) { "No se cumplió a tiempo: $what" }
            Thread.sleep(POLL_MILLIS)
        }
    }

    private data class Delivery(
        val publishedAccount: String?,
        val value: String,
    )

    @Test
    fun `un resultado nuevo de A abierto en el principal no se entrega con B ya publicada desde otro hilo`() {
        val store = signedInAsA()
        val source = MutableStateFlow<ForAccount<String>?>(null)
        val armed = AtomicBoolean(true)
        val opened = CountDownLatch(1)
        val entered = CountDownLatch(1)
        val signInB = AtomicReference<SignInResult>()
        // La barrera: DESPUÉS de abrir el sello con A (transform solo corre con el sello abierto) y ANTES de entregar.
        val view =
            source.openedFor(store.state, NOTHING) { value ->
                if (value == NEW_RESULT_OF_A && armed.compareAndSet(true, false)) {
                    opened.countDown()
                    entered.await(HOLD_MILLIS, TimeUnit.MILLISECONDS)
                }
                value
            }
        val deliveries = Collections.synchronizedList(mutableListOf<Delivery>())
        uiScope.launch { view.collect { deliveries += Delivery(store.state.value.signedInAccount(), it) } }
        awaitUntil("la primera entrega") { deliveries.isNotEmpty() }

        // Un resultado de A que nunca se mostró: su primera entrega es la que queda detenida en la barrera.
        source.value = ForAccount.seal(ACCOUNT_A, NEW_RESULT_OF_A)
        assertTrue("El colector no abrió el sello", opened.await(WAIT_SECONDS, TimeUnit.SECONDS))
        val thread = enterBFromAnotherThread(store, entered, signInB)
        thread.join(TimeUnit.SECONDS.toMillis(WAIT_SECONDS))

        assertEquals(SignInResult.Success, signInB.get())
        awaitUntil("la entrega de B") { deliveries.lastOrNull() == Delivery(ACCOUNT_B, NOTHING) }
        val leaked = deliveries.filter { it.value == NEW_RESULT_OF_A && it.publishedAccount != ACCOUNT_A }
        assertEquals("Entregas de A con otra cuenta publicada: $deliveries", emptyList<Delivery>(), leaked)
    }

    @Test
    fun `mientras el principal esta ocupado la sesion publicada no cambia aunque otro hilo entre con B`() {
        val store = signedInAsA()
        val seenWhileBusy = Collections.synchronizedList(mutableListOf<SessionState>())
        val busy = CountDownLatch(1)
        val entered = CountDownLatch(1)
        val signInB = AtomicReference<SignInResult>()
        // El principal queda ocupado (como un colector entre abrir y entregar) y mira la sesión publicada todo ese rato.
        uiScope.launch {
            busy.countDown()
            val until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(HOLD_MILLIS)
            while (System.nanoTime() < until && entered.count > 0) {
                seenWhileBusy += store.state.value
                Thread.sleep(POLL_MILLIS)
            }
            seenWhileBusy += store.state.value
        }
        assertTrue(busy.await(WAIT_SECONDS, TimeUnit.SECONDS))
        val thread = enterBFromAnotherThread(store, entered, signInB)
        thread.join(TimeUnit.SECONDS.toMillis(WAIT_SECONDS))

        assertEquals(SignInResult.Success, signInB.get())
        assertEquals(SessionState.SignedIn(ACCOUNT_B), store.state.value)
        assertTrue(
            "Con el principal ocupado la sesión cambió desde otro hilo: ${seenWhileBusy.toSet()}",
            seenWhileBusy.all { it == SessionState.SignedIn(ACCOUNT_A) },
        )
    }

    private companion object {
        const val ACCOUNT_A = "user-a"
        const val ACCOUNT_B = "user-b"
        const val NOTHING = "nada"
        const val NEW_RESULT_OF_A = "pedido-de-A-nunca-mostrado"

        // Cuánto retiene el principal; sin la corrección, B debe entrar dentro de este plazo para que la prueba falle.
        const val HOLD_MILLIS = 5_000L
        const val WAIT_SECONDS = 10L
        const val POLL_MILLIS = 5L
    }
}
