package com.tindivo.customer.feature.cart

import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.feature.catalog.business.BusinessCartViewModel
import com.tindivo.customer.feature.catalog.home.HomeBagViewModel
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.support.FaultyDataStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.math.BigDecimal
import java.time.Clock

/**
 * C3-R2-2 en la bolsa: leerla lanza `IOException`, al abrir o después de haberla leído. Ninguna de las pantallas que la
 * miran cierra la app (aquí, la excepción sin capturar haría fallar el `runTest`), la bolsa no se da por vacía ni se
 * toca, y vuelve sola con el disco.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CartReadFailureTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private val session = FakeSessionStore()
    private val line = CartLine("pollo", "Pollo", BigDecimal("10.00"), emptyList(), null, 2, null)
    private val saved = checkNotNull(Cart("biz", "Pollería", listOf(line)).toSnapshot())
    private val disk = FaultyDataStore<CartSnapshot?>(saved)
    private val store = CartStore(disk, session.state)

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private inner class Screens(
        scope: TestScope,
    ) {
        val bag =
            CartViewModel(store, session, CartMenuSource { CartMenuResult.Unavailable }, ServerClock(Clock.systemUTC()))
        val home = HomeBagViewModel(store, session)
        val menu = BusinessCartViewModel(store, session)

        init {
            scope.backgroundScope.launch(dispatcher) { bag.state.collect {} }
            scope.backgroundScope.launch(dispatcher) { home.count.collect {} }
            scope.backgroundScope.launch(dispatcher) { menu.cart.collect {} }
        }
    }

    private fun TestScope.assertRecovers(screens: Screens) {
        disk.failReads = false
        advanceTimeBy(ONE_MINUTE_MILLIS)
        runCurrent()
        assertTrue(screens.bag.state.value is CartUiState.Filled)
        assertEquals(2, screens.home.count.value)
        assertEquals(
            2,
            screens.menu.cart.value
                ?.count,
        )
        assertEquals(saved, disk.disk.value)
        assertEquals(0, disk.writes)
    }

    @Test
    fun `si la primera lectura falla la bolsa sigue cargando, no vacia, y vuelve con el disco`() =
        runTest(dispatcher) {
            disk.failReads = true
            val screens = Screens(this)
            advanceTimeBy(ONE_MINUTE_MILLIS)

            assertEquals(CartUiState.Loading, screens.bag.state.value)
            assertRecovers(screens)
        }

    @Test
    fun `si la lectura falla despues de haber leido se conserva lo que se veia, y vuelve con el disco`() =
        runTest(dispatcher) {
            val screens = Screens(this)
            assertTrue(screens.bag.state.value is CartUiState.Filled)

            disk.failReads = true
            advanceTimeBy(ONE_MINUTE_MILLIS)

            assertTrue(screens.bag.state.value is CartUiState.Filled)
            assertRecovers(screens)
        }

    @Test
    fun `quien pregunta una sola vez sigue enterandose de que no se pudo leer`() {
        disk.failReads = true
        assertThrows(IOException::class.java) { runTest(dispatcher) { store.current() } }
    }

    private companion object {
        const val ONE_MINUTE_MILLIS = 60_000L
    }
}
