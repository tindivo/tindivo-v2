package com.tindivo.customer.feature.catalog.business

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.cart.AddResult
import com.tindivo.customer.feature.cart.CartLine
import com.tindivo.customer.feature.cart.CartSerializer
import com.tindivo.customer.feature.cart.CartSnapshot
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.cart.fingerprint
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.support.NO_ACCOUNT_SESSION
import com.tindivo.customer.support.NO_ACCOUNT_SESSION_STORE
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal

@OptIn(ExperimentalCoroutinesApi::class)
class BusinessCartViewModelTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var store: CartStore

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        store = openStore(NO_ACCOUNT_SESSION)
    }

    /** La bolsa con [session] como cuenta vigente (el archivo se abre recién al usarla). */
    private fun openStore(session: StateFlow<SessionState>) =
        CartStore(
            testDataStore(
                serializer = CartSerializer,
                corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                scope = CoroutineScope(dispatcher),
                produceFile = { File(folder.root, "tindivo_cart.json") },
            ),
            session,
        )

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun line(
        itemId: String = "plato",
        quantity: Int = 1,
    ) = CartLine(itemId, "Lomo", BigDecimal("12.50"), emptyList(), null, quantity, null)

    /** Agrega y espera el resultado: el guardado en disco no es instantáneo. */
    private suspend fun BusinessCartViewModel.addAwait(
        businessId: String,
        businessName: String,
        line: CartLine,
    ): AddOutcome {
        add(businessId, businessName, line)
        return checkNotNull(outcome.first { it != null })
    }

    @Test
    fun `agregar guarda el plato, avisa y la barra suma unidades y subtotal`() =
        runTest {
            val viewModel = BusinessCartViewModel(store, NO_ACCOUNT_SESSION_STORE)

            val outcome = viewModel.addAwait("n", "Pollería", line(quantity = 2))

            assertEquals(AddOutcome.Added(capped = false), outcome)
            val bar = cartBarFor(store.current(), "N")
            assertEquals(2, bar?.count)
            assertEquals("S/ 25.00", bar?.subtotal?.replace('\u00A0', ' '))
            viewModel.consumeOutcome()
            assertNull(viewModel.outcome.value)
        }

    @Test
    fun `pasarse de 50 avisa que se topo`() =
        runTest {
            val viewModel = BusinessCartViewModel(store, NO_ACCOUNT_SESSION_STORE)
            viewModel.addAwait("n", "Pollería", line(quantity = 40))
            viewModel.consumeOutcome()

            val outcome = viewModel.addAwait("n", "Pollería", line(quantity = 20))

            assertEquals(AddOutcome.Added(capped = true), outcome)
            assertEquals(50, store.current()?.count)
        }

    @Test
    fun `un plato de otro restaurante pide decidir y mantener no toca la bolsa`() =
        runTest {
            val viewModel = BusinessCartViewModel(store, NO_ACCOUNT_SESSION_STORE)
            viewModel.addAwait("n", "Pollería", line())
            viewModel.consumeOutcome()

            val outcome = viewModel.addAwait("m", "Chifa", line("arroz"))

            assertEquals(AddOutcome.OtherBusiness("Pollería", "Chifa"), outcome)
            viewModel.consumeOutcome()
            assertEquals("n", store.current()?.businessId)
            // Sin plato pendiente, confirmar no hace nada.
            viewModel.replaceWithPending()
            assertNull(viewModel.outcome.value)
            assertEquals("n", store.current()?.businessId)
        }

    @Test
    fun `vaciar y empezar reemplaza la bolsa por el plato pendiente`() =
        runTest {
            val viewModel = BusinessCartViewModel(store, NO_ACCOUNT_SESSION_STORE)
            viewModel.addAwait("n", "Pollería", line())
            viewModel.consumeOutcome()
            viewModel.addAwait("m", "Chifa", line("arroz", quantity = 3))

            viewModel.replaceWithPending()

            assertEquals(
                AddOutcome.Added(capped = false),
                checkNotNull(viewModel.outcome.first { it is AddOutcome.Added }),
            )
            val cart = checkNotNull(store.current())
            assertEquals("Chifa", cart.businessName)
            assertEquals(3, cart.count)
        }

    @Test
    fun `la barra solo sale si la bolsa es de este negocio`() =
        runTest {
            val viewModel = BusinessCartViewModel(store, NO_ACCOUNT_SESSION_STORE)
            assertNull(cartBarFor(null, "n"))
            viewModel.addAwait("n", "Pollería", line())

            assertNull(cartBarFor(store.current(), "otro"))
            assertEquals(1, cartBarFor(store.current(), "n")?.count)
        }

    @Test
    fun `con la bolsa reservada por otra cuenta, agregar pregunta y no mezcla`() =
        runTest {
            val session = FakeSessionStore(SessionState.SignedIn("A"))
            store = openStore(session.state)
            val first = store.add("n", "Pollería", line("a"), accountId = "A") as AddResult.Added
            store.reserve("A", first.cart.fingerprint()) { true }
            session.switchTo("B")
            val before = store.current()
            val viewModel = BusinessCartViewModel(store, session)

            val outcome = viewModel.addAwait("n", "Pollería", line("b"))

            assertEquals(AddOutcome.ReservedByOtherAccount, outcome)
            assertEquals(before, store.current())
        }

    @Test
    fun `la cuenta dueña de la bolsa reservada no se ve ajena mientras la sesion aun se lee`() =
        runTest {
            val session = FakeSessionStore(SessionState.Unknown)
            store = openStore(session.state)
            val first = store.add("n", "Pollería", line("a")) as AddResult.Added
            store.reserve("A", first.cart.fingerprint()) { true }
            val viewModel = BusinessCartViewModel(store, session)

            viewModel.add("n", "Pollería", line("b"))
            // La sesión todavía no se lee: no se decide nada (ni se pregunta, ni se agrega).
            assertNull(viewModel.outcome.value)
            session.switchTo("A")

            assertEquals(AddOutcome.Added(capped = false), checkNotNull(viewModel.outcome.first { it != null }))
            assertEquals(2, checkNotNull(store.current()).lines.size)
        }
}
