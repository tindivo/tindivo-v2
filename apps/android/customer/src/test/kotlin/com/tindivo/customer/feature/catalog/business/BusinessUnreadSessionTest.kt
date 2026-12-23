package com.tindivo.customer.feature.catalog.business

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.cart.AddAllResult
import com.tindivo.customer.feature.cart.CartLine
import com.tindivo.customer.feature.cart.CartSerializer
import com.tindivo.customer.feature.cart.CartSnapshot
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.checkout.FlakyCartData
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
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
 * «Agregar» y «Vaciar y empezar» no pierden la bolsa de una cuenta: ni con la sesión que no se lee a tiempo (arranque
 * lento), ni si entra otra cuenta entre la comprobación y la escritura.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class BusinessUnreadSessionTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val dispatcher = StandardTestDispatcher()
    private val session = FakeSessionStore(SessionState.Unknown)
    private lateinit var disk: FlakyCartData
    private lateinit var store: CartStore
    private lateinit var viewModel: BusinessCartViewModel

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        disk =
            FlakyCartData(
                testDataStore(
                    serializer = CartSerializer,
                    corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                    scope = CoroutineScope(dispatcher),
                    produceFile = { File(folder.root, "tindivo_cart.json") },
                ),
            )
        store = CartStore(disk, session.state)
        viewModel = BusinessCartViewModel(store, session)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun line(id: String) = CartLine(id, "Plato $id", BigDecimal("12.50"), emptyList(), null, 1, null)

    /** La bolsa que [account] repuso con «Volver a pedir»: lleva su dueño. */
    private suspend fun bagOf(
        account: String,
        businessId: String,
        dish: String,
    ) = assertEquals(
        AddAllResult.Added,
        store.addAll(businessId, "Negocio $businessId", listOf(line(dish)), true, account) { true },
    )

    private suspend fun saved(): CartSnapshot? = disk.data.first()

    private suspend fun savedDishes(): List<String> = saved()?.lines.orEmpty().map { it.itemId }

    /** Toca «Agregar» y pasa el plazo de espera de la sesión sin que se lea. */
    private fun TestScope.addPastTheWait(businessId: String) {
        viewModel.add(businessId, "Negocio $businessId", line("papas"))
        runCurrent()
        advanceTimeBy(PAST_SESSION_WAIT_MILLIS)
        runCurrent()
    }

    @Test
    fun `con la sesion sin leer no se pisa la bolsa con dueno y se avisa`() =
        runTest(dispatcher) {
            for (businessId in listOf("n", "m")) {
                bagOf(ACCOUNT_A, "n", "pollo")
                val before = saved()

                addPastTheWait(businessId)

                assertEquals(before, saved())
                assertEquals(AddOutcome.Failed, viewModel.outcome.value)
                viewModel.consumeOutcome()
            }
        }

    @Test
    fun `si la sesion se conoce justo despues del plazo el plato entra en la bolsa de su cuenta`() =
        runTest(dispatcher) {
            bagOf(ACCOUNT_A, "n", "pollo")
            val gate = disk.holdNextBeforeTransform()
            addPastTheWait("n")
            assertTrue(gate.reached.isCompleted)

            session.switchTo(ACCOUNT_A)
            gate.open()
            advanceUntilIdle()

            assertEquals(AddOutcome.Added(capped = false), viewModel.outcome.value)
            assertEquals(listOf("pollo", "papas"), savedDishes())
            assertEquals(ACCOUNT_A, saved()?.owner)
        }

    @Test
    fun `si la sesion se conoce al terminar la escritura el plato tampoco se pierde en silencio`() =
        runTest(dispatcher) {
            bagOf(ACCOUNT_A, "n", "pollo")
            val gate = disk.holdNextAfterWrite()
            addPastTheWait("n")
            assertTrue(gate.reached.isCompleted)

            session.switchTo(ACCOUNT_A)
            gate.open()
            advanceUntilIdle()

            assertEquals(AddOutcome.Added(capped = false), viewModel.outcome.value)
            assertEquals(listOf("pollo", "papas"), savedDishes())
        }

    @Test
    fun `con una sesion que nunca se lee se sigue agregando a una bolsa vacia o sin dueno`() =
        runTest(dispatcher) {
            addPastTheWait("n")
            assertEquals(AddOutcome.Added(capped = false), viewModel.outcome.value)
            viewModel.consumeOutcome()

            viewModel.add("n", "Negocio n", line("pollo"))
            advanceUntilIdle()

            assertEquals(AddOutcome.Added(capped = false), viewModel.outcome.value)
            assertEquals(listOf("papas", "pollo"), savedDishes())
            assertNull(saved()?.owner)
        }

    @Test
    fun `si entra B antes de la escritura, vaciar y empezar de A no pisa la bolsa de B`() =
        runTest(dispatcher) {
            session.switchTo(ACCOUNT_A)
            store.add("n", "Negocio n", line("pollo"))
            viewModel.add("m", "Negocio m", line("arroz"))
            advanceUntilIdle()
            assertEquals(AddOutcome.OtherBusiness("Negocio n", "Negocio m"), viewModel.outcome.value)

            val gate = disk.holdNextBeforeTransform()
            viewModel.replaceWithPending()
            runCurrent()
            assertTrue(gate.reached.isCompleted)
            session.switchTo(ACCOUNT_B)
            bagOf(ACCOUNT_B, "z", "ceviche")
            gate.open()
            advanceUntilIdle()

            assertEquals(listOf("ceviche"), savedDishes())
            assertEquals(ACCOUNT_B, saved()?.owner)
            assertNull(viewModel.outcome.value)
        }

    private companion object {
        const val ACCOUNT_A = "user-a"
        const val ACCOUNT_B = "user-b"

        /** Algo más que lo que «Agregar» espera a la sesión (3 s). */
        const val PAST_SESSION_WAIT_MILLIS = 3_100L
    }
}
