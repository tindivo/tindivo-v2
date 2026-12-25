package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.cart.CartLine
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.cart.fingerprint
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigDecimal
import java.util.Collections

/**
 * CAX-002: las líneas de la bolsa que el checkout muestra son de la cuenta vigente. Con la bolsa de A (con dueño) en
 * pantalla, un cambio de cuenta, un cierre de sesión o una bolsa que desaparece no dejan NINGUNA línea de A en ninguna
 * de las emisiones posteriores, sin importar si llegó antes la sesión o la bolsa.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutBagLinesTest : CheckoutHarness() {
    private suspend fun TestScope.bagOfA() {
        val line = CartLine(ITEM_ID, "1/4 de pollo de A", BigDecimal("12.50"), emptyList(), null, 2, null)
        cartStore.addAll(BUSINESS_ID, "Pollería de A", listOf(line), true, "user-1") { true }
        advanceUntilIdle()
    }

    private fun TestScope.recordFromNow(viewModel: CheckoutViewModel): List<CheckoutUiState> {
        val seen = Collections.synchronizedList(mutableListOf<CheckoutUiState>())
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { viewModel.state.collect { seen += it } }
        return seen
    }

    @Test
    fun `con la bolsa de A en pantalla, B entra y ninguna emision conserva lineas de A`() =
        runTest(dispatcher) {
            bagOfA()
            val viewModel = viewModel()
            advanceUntilIdle()
            assertTrue(
                "A debía ver su bolsa",
                viewModel.state.value.lines
                    .isNotEmpty(),
            )
            val seen = recordFromNow(viewModel)

            session.switchTo("user-2")
            advanceUntilIdle()

            assertTrue(seen.toString(), seen.drop(1).all { it.lines.isEmpty() })
            assertEquals(emptyList<BagLineUi>(), viewModel.state.value.lines)
        }

    @Test
    fun `con la bolsa de A en pantalla, se cierra la sesion y ninguna emision conserva lineas`() =
        runTest(dispatcher) {
            bagOfA()
            val viewModel = viewModel()
            advanceUntilIdle()
            assertTrue(
                viewModel.state.value.lines
                    .isNotEmpty(),
            )
            val seen = recordFromNow(viewModel)

            session.signOut()
            advanceUntilIdle()

            assertTrue(seen.toString(), seen.drop(1).all { it.lines.isEmpty() })
            assertEquals(emptyList<BagLineUi>(), viewModel.state.value.lines)
        }

    @Test
    fun `si la bolsa desaparece de la cuenta vigente las lineas se vacian`() =
        runTest(dispatcher) {
            fillCart()
            val viewModel = viewModel()
            advanceUntilIdle()
            assertTrue(
                viewModel.state.value.lines
                    .isNotEmpty(),
            )
            val seen = recordFromNow(viewModel)

            cartStore.clear("user-1", checkNotNull(cartStore.current()).fingerprint())
            advanceUntilIdle()

            assertTrue(seen.toString(), seen.drop(1).all { it.lines.isEmpty() })
            assertEquals(emptyList<BagLineUi>(), viewModel.state.value.lines)
        }

    /** La bolsa se entera del cambio de cuenta DESPUÉS que el checkout (sesión propia, atrasada). */
    private fun laggingCart(): MutableStateFlow<SessionState> {
        val cartSession = MutableStateFlow<SessionState>(SessionState.SignedIn("user-1"))
        cartStore = CartStore(cartDisk, cartSession)
        return cartSession
    }

    @Test
    fun `si la sesion cambia antes que la bolsa, B no carga el negocio de A`() =
        runTest(dispatcher) {
            val cartSession = laggingCart()
            bagOfA()
            val viewModel = viewModel()
            advanceUntilIdle()
            assertTrue("A debía cargar su negocio", sent("GET", "/public/businesses/$BUSINESS_ID").isNotEmpty())
            requests.clear()

            session.switchTo("user-2")
            advanceUntilIdle()
            cartSession.value = SessionState.SignedIn("user-2")
            advanceUntilIdle()

            assertEquals(emptyList<String>(), sent("GET", "/public/businesses/$BUSINESS_ID").map { it.url.toString() })
            assertEquals(emptyList<BagLineUi>(), viewModel.state.value.lines)
        }

    @Test
    fun `si la bolsa cambia antes que la sesion, ninguna emision conserva lineas de A`() =
        runTest(dispatcher) {
            val cartSession = laggingCart()
            bagOfA()
            val viewModel = viewModel()
            advanceUntilIdle()
            assertTrue(
                viewModel.state.value.lines
                    .isNotEmpty(),
            )
            val seen = recordFromNow(viewModel)

            cartSession.value = SessionState.SignedIn("user-2")
            advanceUntilIdle()

            assertTrue(seen.toString(), seen.drop(1).all { it.lines.isEmpty() })
            session.switchTo("user-2")
            advanceUntilIdle()
            assertTrue(seen.toString(), seen.drop(1).all { it.lines.isEmpty() })
        }
}
