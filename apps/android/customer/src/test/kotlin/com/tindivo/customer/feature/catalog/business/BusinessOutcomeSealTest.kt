package com.tindivo.customer.feature.catalog.business

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.cart.CartLine
import com.tindivo.customer.feature.cart.CartSerializer
import com.tindivo.customer.feature.cart.CartSnapshot
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal

/**
 * El resultado de «Agregar» y el plato pendiente llevan el sello de la cuenta que tocó: con la bolsa de A de otro
 * negocio, ni B ni un invitado ven el nombre del negocio de A, y «Reemplazar» no pisa la bolsa de A.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class BusinessOutcomeSealTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val dispatcher = UnconfinedTestDispatcher()
    private val session = FakeSessionStore()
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
                session.state,
            )
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun line(id: String) = CartLine(id, "Lomo", BigDecimal("12.50"), emptyList(), null, 1, null)

    /** A tiene la bolsa de «Pollería de A» y toca agregar un plato de otro negocio: queda la pregunta pendiente. */
    private suspend fun TestScope.askedByA(): Pair<BusinessCartViewModel, MutableList<AddOutcome?>> {
        store.add("n", "Pollería de A", line("pollo"))
        val viewModel = BusinessCartViewModel(store, session)
        val seen = mutableListOf<AddOutcome?>()
        backgroundScope.launch(dispatcher) { viewModel.outcome.collect { seen += it } }
        viewModel.add("m", "Chifa", line("arroz"))
        viewModel.outcome.first { it != null }
        assertEquals(AddOutcome.OtherBusiness("Pollería de A", "Chifa"), viewModel.outcome.value)
        return viewModel to seen
    }

    @Test
    fun `si entra B el nombre del negocio de A no se ve y reemplazar no escribe`() =
        runTest(dispatcher) {
            val (viewModel, seen) = askedByA()
            val before = seen.size

            session.switchTo("user-2")

            assertNull(viewModel.outcome.value)
            assertTrue("Ninguna emision de B con lo de A: $seen", seen.drop(before).none { it != null })
            viewModel.replaceWithPending()
            assertEquals("n", store.current()?.businessId)
            assertNull(viewModel.outcome.value)
        }

    @Test
    fun `si se cierra la sesion el nombre del negocio de A no se ve y reemplazar no escribe`() =
        runTest(dispatcher) {
            val (viewModel, seen) = askedByA()
            val before = seen.size

            session.switchToSignedOut()

            assertNull(viewModel.outcome.value)
            assertTrue("Ninguna emision de un invitado con lo de A: $seen", seen.drop(before).none { it != null })
            viewModel.replaceWithPending()
            assertEquals("n", store.current()?.businessId)
        }

    @Test
    fun `si B consume el resultado, el plato pendiente de A no sobrevive y A no lo reemplaza al volver`() =
        runTest(dispatcher) {
            val (viewModel, _) = askedByA()

            session.switchTo("user-2")
            viewModel.consumeOutcome()
            session.switchTo("user-1")
            viewModel.replaceWithPending()

            assertEquals("n", store.current()?.businessId)
            assertNull(viewModel.outcome.value)
        }
}
