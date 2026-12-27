package com.tindivo.customer.feature.cart

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.core.network.CatalogRepository
import com.tindivo.core.network.ClientInfo
import com.tindivo.core.network.RetryInterceptor
import com.tindivo.core.network.createOkHttpClient
import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.di.CatalogCartMenuSource
import com.tindivo.customer.support.NO_ACCOUNT_SESSION
import com.tindivo.customer.support.NO_ACCOUNT_SESSION_STORE
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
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
import java.math.BigDecimal
import java.time.Clock

@OptIn(ExperimentalCoroutinesApi::class)
class CartViewModelTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var store: CartStore

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        store =
            CartStore(
                testDataStore(
                    serializer = CartSerializer,
                    corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                    scope = CoroutineScope(dispatcher),
                    produceFile = { File(folder.root, "tindivo_cart.json") },
                ),
                NO_ACCOUNT_SESSION,
            )
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    /** La carta no se puede pedir: estas pruebas son de las cantidades, no de la validación. */
    private fun unreachableCatalog() =
        CatalogRepository(
            "http://127.0.0.1:1/api/v1",
            createOkHttpClient(ClientInfo("customer", "0.1.0", "1"), retry = RetryInterceptor(sleeper = { _, _ -> })),
            dispatcher,
        )

    private fun viewModel() =
        CartViewModel(
            store,
            NO_ACCOUNT_SESSION_STORE,
            CatalogCartMenuSource(unreachableCatalog()),
            ServerClock(Clock.systemUTC()),
        )

    private fun line(
        itemId: String = "plato",
        price: String = "12.50",
        quantity: Int = 1,
        modifiers: List<CartModifier> = emptyList(),
        note: String? = null,
    ) = CartLine(itemId, "Lomo $itemId", BigDecimal(price), modifiers, note, quantity, null)

    private fun String.plain() = replace('\u00A0', ' ')

    private suspend fun CartViewModel.filled(): CartUiState.Filled =
        state.first {
            it is CartUiState.Filled
        } as CartUiState.Filled

    @Test
    fun `sin bolsa la pantalla esta vacia`() {
        assertEquals(CartUiState.Empty, null.toUi(viewer = null))
        assertEquals(CartUiState.Empty, Cart("n", "Negocio", emptyList()).toUi(viewer = null))
    }

    @Test
    fun `cada linea muestra sus opciones, su nota y su total exacto`() {
        val queso = CartModifier("queso", "Extras", "Queso", BigDecimal("2.50"))
        val cart =
            Cart(
                "n",
                "Pollería",
                listOf(line(price = "10.10", quantity = 3, modifiers = listOf(queso), note = "sin ají"), line("b")),
            )

        val ui = cart.toUi(viewer = null) as CartUiState.Filled

        assertEquals("Pollería", ui.businessName)
        assertEquals(listOf(CartOptionUi("Extras", "Queso")), ui.lines[0].options)
        assertEquals("sin ají", ui.lines[0].note)
        // (10.10 + 2.50) × 3 = 37.80; más 12.50 = 50.30.
        assertEquals("S/ 37.80", ui.lines[0].total.plain())
        assertEquals("S/ 50.30", ui.subtotal.plain())
        assertFalse(ui.lines[0].minusRemoves)
        assertTrue(ui.lines[1].minusRemoves)
    }

    @Test
    fun `cada linea lleva la foto de su plato, o null si no tiene`() {
        val withPhoto = line("a").copy(imageUrl = "https://img.test/a.webp")
        val ui = Cart("n", "Negocio", listOf(withPhoto, line("b"))).toUi(viewer = null) as CartUiState.Filled
        assertEquals("https://img.test/a.webp", ui.lines[0].imageUrl)
        assertNull(ui.lines[1].imageUrl)
    }

    @Test
    fun `con 50 unidades no se puede subir mas`() {
        val ui = Cart("n", "Negocio", listOf(line(quantity = MAX_QUANTITY))).toUi(viewer = null) as CartUiState.Filled
        assertFalse(ui.lines.single().canIncrease)
    }

    private suspend fun CartViewModel.awaitQuantity(quantity: Int) =
        state.first { it is CartUiState.Filled && it.lines.single().quantity == quantity }

    @Test
    fun `sumar y restar unidades cambia la linea y se detiene en 1`() =
        runTest {
            store.add("n", "Pollería", line(quantity = 2))
            val viewModel = viewModel()
            backgroundScope.launch(dispatcher) { viewModel.state.collect {} }
            val bag = viewModel.filled().bag
            val signature =
                viewModel
                    .filled()
                    .lines
                    .single()
                    .signature

            viewModel.changeQuantity(bag, signature, 1)
            viewModel.awaitQuantity(3)
            viewModel.changeQuantity(bag, signature, -1)
            viewModel.awaitQuantity(2)
            viewModel.changeQuantity(bag, signature, -1)
            viewModel.awaitQuantity(1)

            // Con 1 unidad el «−» no hace nada: para sacar el plato está quitar.
            viewModel.changeQuantity(bag, signature, -1)
            assertEquals(1, store.current()?.count)
        }

    @Test
    fun `quitar una linea y vaciar la bolsa`() =
        runTest {
            store.add("n", "Pollería", line("a"))
            store.add("n", "Pollería", line("b"))
            val viewModel = viewModel()
            backgroundScope.launch(dispatcher) { viewModel.state.collect {} }
            val shown = viewModel.filled()
            val first = shown.lines.first().signature

            viewModel.remove(shown.bag, first)
            val after = viewModel.state.first { it is CartUiState.Filled && it.lines.size == 1 } as CartUiState.Filled
            assertEquals(listOf("Lomo b"), after.lines.map { it.name })

            viewModel.clear(after.bag)
            assertEquals(CartUiState.Empty, viewModel.state.first { it == CartUiState.Empty })
        }
}
