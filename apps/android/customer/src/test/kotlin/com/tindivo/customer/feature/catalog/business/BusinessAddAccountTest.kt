package com.tindivo.customer.feature.catalog.business

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.cart.CartLine
import com.tindivo.customer.feature.cart.CartSerializer
import com.tindivo.customer.feature.cart.CartSnapshot
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.checkout.FlakyCartData
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.signedInAccount
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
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
 * CAX-004 (Codex, ronda 3 de N6): «Agregar» calcula y sella con la MISMA cuenta. Hay guardada una bolsa repuesta por A
 * (con dueño); B tiene la sesión y toca «Agregar» de otro negocio. La escritura se detiene ANTES de su transform, entra
 * A, la transform corre con A vigente y luego vuelve B. Ni una lectura ni una emisión de `outcome` para B puede llevar el
 * negocio de la bolsa de A, y la bolsa de A queda como estaba.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class BusinessAddAccountTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val dispatcher = StandardTestDispatcher()
    private val session = FakeSessionStore(SessionState.SignedIn(ACCOUNT_A))
    private lateinit var disk: FlakyCartData
    private lateinit var store: CartStore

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
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun line(id: String) = CartLine(id, "Plato $id", BigDecimal("12.50"), emptyList(), null, 1, null)

    @Test
    fun `si la transform de Agregar corre con A vigente, B nunca recibe el negocio de la bolsa de A`() =
        runTest(dispatcher) {
            store.addAll("n", BUSINESS_OF_A, listOf(line("pollo")), true, ACCOUNT_A) { true }
            advanceUntilIdle()
            session.switchTo(ACCOUNT_B)
            val viewModel = BusinessCartViewModel(store, session)
            val seen = mutableListOf<Pair<String?, AddOutcome?>>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                viewModel.outcome.collect { seen += session.state.value.signedInAccount() to it }
            }

            // B toca «Agregar»; la escritura queda detenida antes de su transform.
            val gate = disk.holdNextBeforeTransform()
            viewModel.add("m", "Chifa", line("arroz"))
            runCurrent()
            assertTrue("La escritura no llegó a la compuerta", gate.reached.isCompleted)
            // Entra A y la transform corre con A vigente; después vuelve B.
            session.switchTo(ACCOUNT_A)
            gate.open()
            advanceUntilIdle()
            session.switchTo(ACCOUNT_B)
            advanceUntilIdle()

            val readByB = viewModel.outcome.value
            assertTrue("B leyó el negocio de A: $readByB", readByB.toString().contains(BUSINESS_OF_A).not())
            val emittedToB = seen.filter { (account, outcome) -> account == ACCOUNT_B && outcome != null }
            assertTrue(
                "Emisiones para B con el negocio de A: $seen",
                emittedToB.none { it.second.toString().contains(BUSINESS_OF_A) },
            )
            assertNull("El toque de B quedó obsoleto: no hay resultado que mostrar", readByB)
            // La bolsa de A no se tocó.
            session.switchTo(ACCOUNT_A)
            advanceUntilIdle()
            assertEquals(BUSINESS_OF_A, store.current()?.businessName)
            assertEquals(listOf("pollo"), store.current()?.lines?.map { it.itemId })
        }

    private companion object {
        const val ACCOUNT_A = "user-a"
        const val ACCOUNT_B = "user-b"
        const val BUSINESS_OF_A = "Pollería de A"
    }
}
