package com.tindivo.customer.feature.orders

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.cart.Cart
import com.tindivo.customer.feature.cart.CartLine
import com.tindivo.customer.feature.cart.CartSerializer
import com.tindivo.customer.feature.cart.CartSnapshot
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * CUS-CRT-012 y la sesión: lo que «Volver a pedir» publica solo es de quien lo pidió. El hilo principal es un
 * [StandardTestDispatcher] y la petición va por un único hilo de verdad: la respuesta vuelve a la cola y la sesión
 * cambia ANTES de que corra su continuación, con el colector de la sesión detrás de ella. Así la prueba depende de la
 * puerta de publicación y no solo de la cancelación de `end()`.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ReorderSessionTest : OrdersHarness() {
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

    private fun cartStore() =
        CartStore(
            testDataStore(
                serializer = CartSerializer,
                corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                scope = CoroutineScope(dispatcher),
                produceFile = { File(folder.root, "tindivo_cart.json") },
            ),
            store.state,
        )

    private fun otherBusinessLine() = CartLine("x", "Ceviche", BigDecimal("18.00"), emptyList(), null, 1, null)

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

    private fun viewModel(
        cart: CartStore,
        sessions: FakeSessionStore = store,
    ) = ReorderViewModel(repository(executor.asCoroutineDispatcher()), sessions, cart)

    private fun awaitRequestThread() {
        executor.submit {}.get(WAIT_SECONDS, TimeUnit.SECONDS)
    }

    /**
     * Pide con A, deja que la respuesta termine en su hilo (su continuación queda en la cola del principal) y entra B:
     * el colector de la sesión queda detrás de esa continuación.
     */
    private fun TestScope.lateSwitchToB(viewModel: ReorderViewModel) {
        viewModel.reorder(orderId)
        runCurrent()
        server.takeRequest()
        awaitRequestThread()
        store.switchTo("user-2")
        runCurrent()
    }

    /** Pide y deja que la respuesta se publique, sin cambiar de cuenta. */
    private fun TestScope.askAndSettle(viewModel: ReorderViewModel) {
        viewModel.reorder(orderId)
        runCurrent()
        awaitRequestThread()
        runCurrent()
    }

    /** Todo lo que se publica, uno por uno: `end()` borra después, así que solo el registro delata un valor ajeno. */
    private fun TestScope.recordOutcomes(viewModel: ReorderViewModel): List<ReorderOutcome?> {
        val seen = mutableListOf<ReorderOutcome?>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { viewModel.outcome.toList(seen) }
        return seen
    }

    private fun session(block: suspend TestScope.() -> Unit) {
        Dispatchers.setMain(main)
        runTest(main) {
            runCurrent()
            block()
        }
    }

    @Test
    fun `sin ningun plato disponible y B entra con la respuesta ya en cola, no se publican los nombres de A`() =
        session {
            server.enqueue(response(200, body("", removed)))
            val cart = cartStore()
            val viewModel = viewModel(cart)
            runCurrent()

            val seen = recordOutcomes(viewModel)

            lateSwitchToB(viewModel)

            assertEquals(emptyList<ReorderOutcome>(), seen.filterNotNull())
            assertNull(viewModel.outcome.value)
            assertNull(cart.cart.first())
        }

    @Test
    fun `con la bolsa de otro negocio y B entra con la respuesta en cola, no hay pregunta y no se escribe`() =
        session {
            server.enqueue(response(200, body(pollo)))
            val cart = cartStore()
            cart.add("otro", "Cevichería", otherBusinessLine())
            val viewModel = viewModel(cart)
            runCurrent()

            val seen = recordOutcomes(viewModel)

            lateSwitchToB(viewModel)
            viewModel.replaceWithPending()
            runCurrent()

            assertEquals(emptyList<ReorderOutcome>(), seen.filterNotNull())
            assertNull(viewModel.outcome.value)
            assertEquals("otro", cart.cart.first()?.businessId)
        }

    @Test
    fun `el servidor falla con 500 y B entra con la respuesta en cola, el error no se publica`() =
        session {
            repeat(RETRIES) { server.enqueue(response(500, SERVER_ERROR_BODY)) }
            val viewModel = viewModel(cartStore())
            runCurrent()

            val seen = recordOutcomes(viewModel)

            lateSwitchToB(viewModel)

            assertEquals(emptyList<ReorderOutcome>(), seen.filterNotNull())
            assertNull(viewModel.outcome.value)
        }

    @Test
    fun `un precio ilegible y B entra con la respuesta en cola, no se publica nada`() =
        session {
            server.enqueue(response(200, body(pollo.replace("\"basePrice\":\"20.00\"", "\"basePrice\":\"veinte\""))))
            val viewModel = viewModel(cartStore())
            runCurrent()

            val seen = recordOutcomes(viewModel)

            lateSwitchToB(viewModel)

            assertEquals(emptyList<ReorderOutcome>(), seen.filterNotNull())
            assertNull(viewModel.outcome.value)
        }

    @Test
    fun `con platos y B entra con la respuesta en cola, la bolsa de A no se escribe ni se publica Ready`() =
        session {
            server.enqueue(response(200, body(pollo)))
            val cart = cartStore()
            val viewModel = viewModel(cart)
            runCurrent()

            val seen = recordOutcomes(viewModel)

            lateSwitchToB(viewModel)

            assertEquals(emptyList<ReorderOutcome>(), seen.filterNotNull())
            assertNull(viewModel.outcome.value)
            assertNull(cart.cart.first())
        }

    @Test
    fun `si la sesion se cierra con la pregunta abierta se borra la pregunta y no se escribe nada en la bolsa`() =
        session {
            server.enqueue(response(200, body(pollo)))
            val cart = cartStore()
            cart.add("otro", "Cevichería", otherBusinessLine())
            val viewModel = viewModel(cart)
            runCurrent()
            askAndSettle(viewModel)
            assertTrue(viewModel.outcome.value is ReorderOutcome.OtherBusiness)

            store.signOutLocally("user-1")
            runCurrent()
            viewModel.replaceWithPending()
            runCurrent()

            assertNull(viewModel.outcome.value)
            assertEquals("otro", cart.cart.first()?.businessId)
        }

    @Test
    fun `con NothingAvailable a la vista, si entra otra cuenta se borra`() =
        session {
            server.enqueue(response(200, body("", removed)))
            val viewModel = viewModel(cartStore())
            runCurrent()
            askAndSettle(viewModel)
            assertTrue(viewModel.outcome.value is ReorderOutcome.NothingAvailable)

            store.switchTo("user-2")
            runCurrent()

            assertNull(viewModel.outcome.value)
        }

    @Test
    fun `despues del fin de la sesion reorder no lanza ninguna peticion`() =
        session {
            val viewModel = viewModel(cartStore())
            runCurrent()
            store.switchTo("user-2")
            runCurrent()
            val before = server.requestCount

            viewModel.reorder(orderId)
            runCurrent()

            assertEquals(before, server.requestCount)
            assertNull(viewModel.outcome.value)
        }

    @Test
    fun `la sesion restaurada tarde deja pedir sin recrear el ViewModel`() =
        session {
            server.enqueue(response(200, body(pollo)))
            val late = FakeSessionStore(SessionState.Unknown)
            val cart = cartStore()
            val viewModel = viewModel(cart, late)
            runCurrent()

            late.switchTo("user-1")
            runCurrent()
            askAndSettle(viewModel)

            assertEquals(ReorderOutcome.Ready(emptyList()), viewModel.outcome.value)
            assertEquals(BUSINESS_ID.toString(), (cart.cart.first() as Cart).businessId)
        }

    private companion object {
        const val WAIT_SECONDS = 10L
        const val RETRIES = 4
        const val SERVER_ERROR_BODY =
            """{"type":"about:blank","title":"Internal Server Error","status":500,"detail":"boom","code":"internal"}"""
    }
}
