package com.tindivo.customer.feature.cart

import androidx.datastore.core.DataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal
import java.time.Clock

/**
 * C3-R2-1: la acción de A se detiene ANTES de su transformación, entra B y repone SU bolsa, con el mismo plato y la misma
 * huella, y recién entonces la acción de A sigue. La bolsa de B queda idéntica: la acción lleva la cuenta que tocó, no la
 * que esté vigente cuando le llega el turno de escribir.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CartLateActionTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val dispatcher = UnconfinedTestDispatcher()
    private val session = FakeSessionStore()
    private lateinit var disk: DataStore<CartSnapshot?>
    private lateinit var gated: GatedDataStore

    /** La bolsa por la que A actúa, con las escrituras retenidas; [cart] es la misma sin retener. */
    private lateinit var slowCart: CartStore
    private lateinit var cart: CartStore

    private val line = CartLine("pollo", "Pollo", BigDecimal("10.00"), emptyList(), null, 2, null)

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        disk =
            testDataStore(
                serializer = CartSerializer,
                corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                scope = CoroutineScope(dispatcher),
                produceFile = { File(folder.root, "tindivo_cart.json") },
            )
        gated = GatedDataStore(disk)
        slowCart = CartStore(gated, session.state)
        cart = CartStore(disk, session.state)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private suspend fun raw(): CartSnapshot? = disk.data.first()

    private suspend fun bagOf(account: String): CartSnapshot {
        val result = cart.addAll("biz", "Pollería", listOf(line), true, account) { true }
        assertEquals(AddAllResult.Added, result)
        return checkNotNull(raw()).also { assertEquals(account, it.owner) }
    }

    /** A pide [action]; antes de que empiece a escribirse, entra B con su bolsa. La de B tiene que quedar idéntica. */
    private suspend fun TestScope.assertLateActionOfASpares(action: suspend CartStore.(Cart) -> Unit) {
        bagOf(USER_A)
        val seenByA = checkNotNull(cart.current())
        gated.hold()
        val job = backgroundScope.launch(dispatcher) { slowCart.action(seenByA) }
        runCurrent()
        assertTrue("La acción de A debía quedar detenida antes de su transformación", gated.waiting && job.isActive)

        session.switchTo(USER_B)
        val bagOfB = bagOf(USER_B)
        assertEquals("El caso exige la misma huella", seenByA.fingerprint(), cart.current()?.fingerprint())
        gated.release()
        job.join()

        assertEquals(bagOfB, raw())
    }

    @Test
    fun `cambiar la cantidad de A no toca la bolsa de B`() =
        runTest(dispatcher) {
            assertLateActionOfASpares { changeQuantity(it.lines.single().signature, 1, USER_A) }
        }

    @Test
    fun `fijar la cantidad de A no toca la bolsa de B`() =
        runTest(dispatcher) {
            assertLateActionOfASpares { setQuantity(it.lines.single().signature, 9, USER_A) }
        }

    @Test
    fun `quitar de A no toca la bolsa de B`() =
        runTest(dispatcher) {
            assertLateActionOfASpares { remove(it.lines.single().signature, USER_A) }
        }

    @Test
    fun `vaciar de A no toca la bolsa de B aunque tenga la misma huella`() =
        runTest(dispatcher) {
            assertLateActionOfASpares { clear(USER_A, it.fingerprint()) }
        }

    /** Lo mismo desde la pantalla: el toque lleva la cuenta de la bolsa que se veía. */
    private suspend fun TestScope.assertLateTapOfASpares(tap: CartViewModel.(CartUiState.Filled) -> Unit) {
        bagOf(USER_A)
        val menus = CartMenuSource { CartMenuResult.Unavailable }
        val viewModel = CartViewModel(slowCart, session, menus, ServerClock(Clock.systemUTC()))
        val shown = viewModel.state.first { it is CartUiState.Filled } as CartUiState.Filled
        gated.hold()
        viewModel.tap(shown)
        assertTrue("El toque de A debía quedar detenido", gated.waiting)

        session.switchTo(USER_B)
        val bagOfB = bagOf(USER_B)
        gated.release()
        runCurrent()

        assertEquals(bagOfB, raw())
    }

    @Test
    fun `el toque de A para sumar no toca la bolsa de B`() =
        runTest(dispatcher) {
            assertLateTapOfASpares { changeQuantity(it.bag, it.lines.single().signature, 1) }
        }

    @Test
    fun `el toque de A para quitar no toca la bolsa de B`() =
        runTest(dispatcher) {
            assertLateTapOfASpares { remove(it.bag, it.lines.single().signature) }
        }

    @Test
    fun `el toque de A para vaciar no toca la bolsa de B`() =
        runTest(dispatcher) {
            assertLateTapOfASpares { clear(it.bag) }
        }

    @Test
    fun `vaciar no toca una bolsa de la misma cuenta distinta de la que se confirmo`() =
        runTest(dispatcher) {
            bagOf(USER_A)
            val confirmed = checkNotNull(cart.current()).fingerprint()
            cart.changeQuantity(line.signature, 1, USER_A)
            val changed = raw()

            cart.clear(USER_A, confirmed)
            assertEquals(changed, raw())

            val current = checkNotNull(cart.current()).fingerprint()
            assertNotEquals(confirmed, current)
            cart.clear(USER_A, current)
            assertNull(raw())
        }

    /** Retiene las escrituras que llegan entre [hold] y [release], antes de que empiece su transformación. */
    private class GatedDataStore(
        private val real: DataStore<CartSnapshot?>,
    ) : DataStore<CartSnapshot?> by real {
        private var gate: CompletableDeferred<Unit>? = null
        var waiting = false
            private set

        fun hold() {
            gate = CompletableDeferred()
        }

        fun release() {
            gate?.complete(Unit)
            gate = null
        }

        override suspend fun updateData(transform: suspend (t: CartSnapshot?) -> CartSnapshot?): CartSnapshot? {
            gate?.let {
                waiting = true
                it.await()
            }
            return real.updateData(transform)
        }
    }

    private companion object {
        const val USER_A = "user-1"
        const val USER_B = "user-2"
    }
}
