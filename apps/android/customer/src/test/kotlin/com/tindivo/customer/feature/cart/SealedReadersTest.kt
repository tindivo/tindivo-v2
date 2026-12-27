package com.tindivo.customer.feature.cart

import androidx.datastore.core.DataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.feature.catalog.business.BusinessCartViewModel
import com.tindivo.customer.feature.catalog.home.HomeBagViewModel
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.ForAccount
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.isSignedInAs
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal
import java.time.Clock

/**
 * CAX-002 de Codex: lo que guarda en caché cada lector de la bolsa lleva el sello de la cuenta, y lo que entrega lo abre
 * con la cuenta vigente en ese momento. La MISMA instancia, con la bolsa de A y B entrando: con 0, 4999 y 5001 ms sin
 * suscriptores, B no recibe NINGUNA emisión con la bolsa de A (se registran todas, no solo la primera).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SealedReadersTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val dispatcher = StandardTestDispatcher()
    private val session = FakeSessionStore()
    private lateinit var store: CartStore

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        fresh("tindivo_cart.json")
    }

    /** Una bolsa nueva en su propio archivo: cada vuelta de una prueba parte de cero. */
    private fun fresh(file: String) {
        current = file
        store = CartStore(storeData(), session.state)
    }

    private var current = "tindivo_cart.json"
    private var data: DataStore<CartSnapshot?>? = null

    /** El mismo archivo de la bolsa actual, abierto una sola vez. */
    private fun storeData(): DataStore<CartSnapshot?> =
        data?.takeIf { dataFile == current } ?: testDataStore(
            serializer = CartSerializer,
            corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
            scope = CoroutineScope(dispatcher),
            produceFile = { File(folder.root, current) },
        ).also {
            data = it
            dataFile = current
        }

    private var dataFile: String? = null

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private suspend fun bagOfA() {
        val line = CartLine("pollo", "Pollo de A", BigDecimal("10.00"), emptyList(), null, 3, null)
        store.addAll("biz-a", "Pollería de A", listOf(line), false, "user-1") { session.isSignedInAs("user-1") }
    }

    /** La carta no responde: aquí importa de quién es la bolsa, no si se puede pedir. */
    private fun cartViewModel() =
        CartViewModel(store, session, {
            CartMenuResult.Unavailable
        }, ServerClock(Clock.systemUTC()))

    /** Suscribe, recoge TODO lo que entrega mientras dure y devuelve el trabajo y la lista. */
    private fun <T> TestScope.record(
        flow: Flow<T>,
        into: MutableList<T>,
    ): Job = backgroundScope.launch(dispatcher) { flow.collect { into += it } }

    /** Con la bolsa de A vista, se cancela la suscripción, pasa [idle] ms, entra B y se vuelve a suscribir. */
    private fun <T> TestScope.afterIdle(
        idle: Long,
        flow: () -> Flow<T>,
        seenByA: MutableList<T>,
        seenByB: MutableList<T>,
    ) {
        val job = record(flow(), seenByA)
        runCurrent()
        job.cancel()
        advanceTimeBy(idle)
        runCurrent()
        session.switchTo("user-2")
        runCurrent()
        record(flow(), seenByB)
        runCurrent()
    }

    private fun idles() = listOf(0L, 4_999L, 5_001L)

    @Test
    fun `CartViewModel no entrega a B la bolsa de A con ningun tiempo sin suscriptores`() =
        runTest(dispatcher) {
            for (idle in idles()) {
                fresh("bag-$idle.json")
                session.switchTo("user-1")
                bagOfA()
                val viewModel = cartViewModel()
                val a = mutableListOf<CartUiState>()
                val b = mutableListOf<CartUiState>()
                afterIdle(idle, { viewModel.state }, a, b)

                assertTrue("A debía ver su bolsa ($idle ms): $a", a.any { it is CartUiState.Filled })
                assertTrue("B no debe ver nada de A ($idle ms): $b", b.none { it is CartUiState.Filled })
            }
        }

    @Test
    fun `HomeBagViewModel no entrega a B el conteo de A con ningun tiempo sin suscriptores`() =
        runTest(dispatcher) {
            for (idle in idles()) {
                fresh("bag-$idle.json")
                session.switchTo("user-1")
                bagOfA()
                val viewModel = HomeBagViewModel(store, session)
                val a = mutableListOf<Int>()
                val b = mutableListOf<Int>()
                afterIdle(idle, { viewModel.count }, a, b)

                assertTrue("A debía ver su bolsa ($idle ms): $a", a.any { it > 0 })
                assertEquals("B no debe ver nada de A ($idle ms): $b", emptyList<Int>(), b.filter { it > 0 })
            }
        }

    @Test
    fun `BusinessCartViewModel no entrega a B la bolsa de A con ningun tiempo sin suscriptores`() =
        runTest(dispatcher) {
            for (idle in idles()) {
                fresh("bag-$idle.json")
                session.switchTo("user-1")
                bagOfA()
                val viewModel = BusinessCartViewModel(store, session)
                val a = mutableListOf<Cart?>()
                val b = mutableListOf<Cart?>()
                afterIdle(idle, { viewModel.cart }, a, b)

                assertTrue("A debía ver su bolsa ($idle ms): $a", a.any { it != null })
                assertTrue("B no debe ver nada de A ($idle ms): $b", b.none { it != null })
            }
        }

    @Test
    fun `pasados 5 s sin suscriptores la copia guardada se suelta y la primera entrega no es la vieja`() =
        runTest(dispatcher) {
            bagOfA()
            val viewModel = cartViewModel()
            val first = mutableListOf<CartUiState>()
            val job = record(viewModel.state, first)
            runCurrent()
            assertTrue(first.last() is CartUiState.Filled)
            job.cancel()
            advanceTimeBy(5_001L)
            runCurrent()

            val again = mutableListOf<CartUiState>()
            record(viewModel.state, again)

            assertEquals(CartUiState.Loading, again.firstOrNull() ?: viewModel.state.value)
            runCurrent()
            assertTrue(again.last() is CartUiState.Filled)
        }

    @Test
    fun `el sello de la bolsa es la sesion con la que se calculo, no la que se lee despues`() =
        runTest(dispatcher) {
            bagOfA()
            // El flujo entrega a A, pero `value` ya dice B (la sesion cambio entre la entrega y esta lectura).
            val laggingSession: StateFlow<SessionState> =
                object : StateFlow<SessionState> by session.state {
                    override val value: SessionState get() = SessionState.SignedIn("user-2")
                }
            val sealedByA = CartStore(storeData(), laggingSession)
            val delivered = mutableListOf<ForAccount<Cart?>>()
            backgroundScope.launch(dispatcher) { sealedByA.cart.collect { delivered += it } }
            runCurrent()

            assertTrue(delivered.isNotEmpty())
            assertTrue("Sellada para A: se abre con A", delivered.all { it.openFor("user-1") != null })
            assertTrue("Y no se abre con B", delivered.all { it.openFor("user-2") == null })
        }

    @Test
    fun `la lectura directa del estado de CartViewModel no abre la bolsa de A para B`() =
        runTest(dispatcher) {
            bagOfA()
            val viewModel = cartViewModel()
            val seen = mutableListOf<CartUiState>()
            record(viewModel.state, seen)
            runCurrent()
            assertTrue(viewModel.state.value is CartUiState.Filled)
            val before = seen.size

            session.switchTo("user-2")

            assertEquals(CartUiState.Loading, viewModel.state.value)
            runCurrent()
            assertTrue(
                "Ninguna emision de B con la bolsa de A: $seen",
                seen.drop(before).none { it is CartUiState.Filled },
            )
        }

    @Test
    fun `la lectura directa del conteo de HomeBagViewModel no abre la bolsa de A para B`() =
        runTest(dispatcher) {
            bagOfA()
            val viewModel = HomeBagViewModel(store, session)
            val seen = mutableListOf<Int>()
            record(viewModel.count, seen)
            runCurrent()
            assertEquals(3, viewModel.count.value)
            val before = seen.size

            session.switchTo("user-2")

            assertEquals(0, viewModel.count.value)
            runCurrent()
            assertTrue("Ninguna emision de B con la bolsa de A: $seen", seen.drop(before).none { it > 0 })
        }

    @Test
    fun `la lectura directa del valor tampoco abre la bolsa de A para B`() =
        runTest(dispatcher) {
            bagOfA()
            val viewModel = BusinessCartViewModel(store, session)
            val seen = mutableListOf<Cart?>()
            record(viewModel.cart, seen)
            runCurrent()
            assertTrue(viewModel.cart.value != null)

            val before = seen.size
            session.switchTo("user-2")

            assertEquals(null, viewModel.cart.value)
            runCurrent()
            assertTrue("Ninguna emision de B con la bolsa de A: $seen", seen.drop(before).none { it != null })
        }
}
