package com.tindivo.customer.feature.orders

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.cart.CartLine
import com.tindivo.customer.feature.cart.CartSerializer
import com.tindivo.customer.feature.cart.CartSnapshot
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.cart.MAX_LINES
import com.tindivo.customer.session.FakeBackend
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.SupabaseSessionStore
import com.tindivo.customer.session.TEST_NOW
import com.tindivo.customer.session.TokenSnapshot
import com.tindivo.customer.session.testClock
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * La puerta de publicación de «Volver a pedir» (CAX-001 de Codex): se comprueba, se asigna y se vuelve a comprobar. El
 * almacén de pruebas cambia de cuenta SOLO en lo que lee `state.value` (a quien colecta no le avisa), así el colector
 * de la sesión no puede limpiar nada: lo que quede o no a la vista lo decide esta puerta.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ReorderPublishGateTest : OrdersHarness() {
    @get:Rule
    val folder = TemporaryFolder()

    private val main = StandardTestDispatcher()
    private val executor = Executors.newSingleThreadExecutor()
    private val orderId = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01")
    private val dish = "7b2a737a-018f-4c2d-9a11-6f0d3c1e8a11"

    @After
    fun shutdownExecutor() {
        executor.shutdownNow()
    }

    /** Un almacén que, una vez armado, deja de ser el de A para quien lee `state.value`; el flujo no se entera. */
    private class SilentlyFlippingStore(
        private val inner: FakeSessionStore,
    ) : SessionStore by inner {
        var flipped = false

        override val state: StateFlow<SessionState> =
            object : StateFlow<SessionState> by inner.state {
                override val value: SessionState
                    get() = if (flipped) SessionState.SignedIn("user-2") else inner.state.value
            }
    }

    private fun cartStore(session: StateFlow<SessionState> = store.state) =
        CartStore(
            testDataStore(
                serializer = CartSerializer,
                corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                scope = CoroutineScope(dispatcher),
                produceFile = { File(folder.root, "tindivo_cart.json") },
            ),
            session,
        )

    private fun line(id: String) = CartLine(id, id, BigDecimal("18.00"), emptyList(), null, 1, null)

    private fun body(
        items: String,
        changes: String = "",
    ) = """{"data":{"orderId":"$orderId","businessId":"$BUSINESS_ID","businessName":"Pollería Rosa",
        "items":[$items],"changes":[$changes]}}"""

    private val pollo =
        """{"menuItemId":"$dish","name":"Pollo","quantity":2,"note":null,"basePrice":"20.00",
        "modifiers":[],"unitPrice":"20.00","imageUrl":null,"thumbnailUrl":null}"""
    private val removed =
        """{"kind":"item_removed","itemName":"Pollo","menuItemId":null,"before":null,"after":null}"""

    private fun awaitRequestThread() {
        executor.submit {}.get(WAIT_SECONDS, TimeUnit.SECONDS)
    }

    private fun session(block: suspend TestScope.() -> Unit) {
        Dispatchers.setMain(main)
        runTest(main) {
            runCurrent()
            block()
        }
    }

    /**
     * Pide con A; en cuanto algo llega a [ReorderViewModel.outcome] la cuenta «cambia» (solo para `state.value`). Al salir
     * de la puerta no queda nada a la vista, sin esperar a ningún colector de sesión.
     */
    private fun TestScope.assertGateClears(
        flipping: SilentlyFlippingStore,
        viewModel: ReorderViewModel,
        ask: () -> Unit = { viewModel.reorder(orderId) },
    ) {
        runCurrent()
        val seen = mutableListOf<ReorderOutcome?>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            viewModel.outcome.collect {
                seen += it
                if (it != null) flipping.flipped = true
            }
        }
        ask()
        runCurrent()
        awaitRequestThread()
        runCurrent()

        assertEquals(true, flipping.flipped)
        assertNull(seen.toString(), viewModel.outcome.value)
    }

    private fun viewModelOn(
        flipping: SilentlyFlippingStore,
        cart: CartStore,
    ) = ReorderViewModel(repository(executor.asCoroutineDispatcher()), flipping, cart)

    @Test
    fun `con Ready, si la cuenta cambia tras asignar, la puerta lo retira`() =
        session {
            server.enqueue(response(200, body(pollo)))
            val flipping = SilentlyFlippingStore(store)
            assertGateClears(flipping, viewModelOn(flipping, cartStore()))
        }

    @Test
    fun `con NothingAvailable, si la cuenta cambia tras asignar, la puerta lo retira`() =
        session {
            server.enqueue(response(200, body("", removed)))
            val flipping = SilentlyFlippingStore(store)
            assertGateClears(flipping, viewModelOn(flipping, cartStore()))
        }

    @Test
    fun `con OtherBusiness, si la cuenta cambia tras asignar, la puerta lo retira y no queda plan pendiente`() =
        session {
            server.enqueue(response(200, body(pollo)))
            val cart = cartStore()
            cart.add("otro", "Cevichería", line("ceviche"))
            val flipping = SilentlyFlippingStore(store)
            val viewModel = viewModelOn(flipping, cart)
            assertGateClears(flipping, viewModel)

            viewModel.replaceWithPending()
            runCurrent()

            assertNull(viewModel.outcome.value)
        }

    @Test
    fun `con BagFull, si la cuenta cambia tras asignar, la puerta lo retira`() =
        session {
            server.enqueue(response(200, body(pollo)))
            val cart = cartStore()
            repeat(MAX_LINES) { cart.add(BUSINESS_ID.toString(), "Pollería Rosa", line("plato-$it")) }
            val flipping = SilentlyFlippingStore(store)
            assertGateClears(flipping, viewModelOn(flipping, cart))
        }

    @Test
    fun `con Failed, si la cuenta cambia tras asignar, la puerta lo retira`() =
        session {
            server.enqueue(response(404, NOT_FOUND_BODY))
            val flipping = SilentlyFlippingStore(store)
            assertGateClears(flipping, viewModelOn(flipping, cartStore()))
        }

    @Test
    fun `con el almacen de sesion real, si B entra antes de que corra la respuesta, no se emite nada de A`() =
        session {
            val backend = FakeBackend().apply { stored = TokenSnapshot("token-a", "user-1", TEST_NOW + 3600) }
            val real = SupabaseSessionStore(backend, testClock, backgroundScope, publisher = Dispatchers.Unconfined)
            runCurrent()
            backend.signInResult = { TokenSnapshot("token-b", "user-2", TEST_NOW + 3600) }
            // La respuesta se queda detenida en el servidor hasta que la tarea de B está en la cola: sin carrera de relojes.
            val arrived = CountDownLatch(1)
            val release = CountDownLatch(1)
            val answer = response(200, body("", removed))
            server.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        arrived.countDown()
                        check(release.await(WAIT_SECONDS, TimeUnit.SECONDS)) { "la prueba no liberó la respuesta" }
                        return answer
                    }
                }
            val viewModel = ReorderViewModel(repository(executor.asCoroutineDispatcher()), real, cartStore(real.state))
            runCurrent()
            val seen = mutableListOf<ReorderOutcome?>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { viewModel.outcome.toList(seen) }

            viewModel.reorder(orderId)
            runCurrent()
            check(arrived.await(WAIT_SECONDS, TimeUnit.SECONDS)) { "la petición no llegó" }
            // B entra: su tarea queda en la cola ANTES de la continuación de la respuesta de A (que aún no existe).
            backgroundScope.launch { real.signInWithGoogle("id-token-b", "nonce", termsPending = false) }
            release.countDown()
            awaitRequestThread()
            runCurrent()

            assertEquals(SessionState.SignedIn("user-2"), real.state.value)
            assertEquals(emptyList<ReorderOutcome>(), seen.filterNotNull())
            assertNull(viewModel.outcome.value)
        }

    private companion object {
        const val WAIT_SECONDS = 10L
        const val NOT_FOUND_BODY =
            """{"type":"about:blank","title":"Not Found","status":404,"detail":"order_not_found","code":"not_found"}"""
    }
}
