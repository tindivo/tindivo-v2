package com.tindivo.customer.feature.cart

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.support.NO_ACCOUNT_SESSION
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal

@OptIn(ExperimentalCoroutinesApi::class)
class CartStoreTest {
    @get:Rule
    val folder = TemporaryFolder()

    private fun file() = File(folder.root, "tindivo_cart.json")

    private fun TestScope.store(
        session: StateFlow<SessionState> = NO_ACCOUNT_SESSION,
        file: File = file(),
    ) = CartStore(
        testDataStore(
            serializer = CartSerializer,
            corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
            scope = CoroutineScope(UnconfinedTestDispatcher(testScheduler)),
            produceFile = { file },
        ),
        session,
    )

    private fun line(
        itemId: String = "plato",
        price: String = "12.50",
        quantity: Int = 1,
        modifiers: List<CartModifier> = emptyList(),
    ) = CartLine(itemId, "Lomo", BigDecimal(price), modifiers, null, quantity, null)

    private suspend fun writeSnapshot(snapshot: CartSnapshot) =
        file().outputStream().use {
            CartSerializer.writeTo(snapshot, it)
        }

    @Test
    fun `sin nada guardado no hay bolsa`() =
        runTest {
            assertNull(store().current())
        }

    @Test
    fun `agregar escribe los importes del archivo como cadena`() =
        runTest {
            val result = store().add("n", "Pollería", line(quantity = 2))

            assertTrue(result is AddResult.Added)
            val text = file().readText()
            assertTrue(text, text.contains("\"basePrice\":\"12.50\""))
        }

    @Test
    fun `la misma firma suma y un plato de otro negocio no toca la bolsa`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line(quantity = 2))
            store.add("n", "Pollería", line(quantity = 3))
            val other = store.add("m", "Chifa", line(itemId = "arroz"))

            assertEquals(AddResult.OtherBusiness("Pollería"), other)
            val cart = checkNotNull(store.current())
            assertEquals(5, cart.count)
            assertEquals("n", cart.businessId)
        }

    @Test
    fun `replace empieza una bolsa nueva del otro negocio`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line())
            store.replace("m", "Chifa", line(itemId = "arroz"))

            val cart = checkNotNull(store.current())
            assertEquals("Chifa", cart.businessName)
            assertEquals(listOf("arroz"), cart.lines.map { it.itemId })
        }

    @Test
    fun `cambiar la cantidad, quitar y vaciar`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line("a"))
            store.add("n", "Pollería", line("b"))
            val signature = checkNotNull(store.current()).lines[0].signature

            store.setQuantity(signature, 4, null)
            assertEquals(5, checkNotNull(store.current()).count)

            store.remove(signature, null)
            assertEquals(listOf("b"), checkNotNull(store.current()).lines.map { it.itemId })

            store.remove(checkNotNull(store.current()).lines.single().signature, null)
            assertNull(store.current())

            store.add("n", "Pollería", line())
            store.clear(null, checkNotNull(store.current()).fingerprint())
            assertNull(store.current())
        }

    @Test
    fun `dos agregados a la vez no se pisan`() =
        runTest {
            val store = store()
            List(10) { async { store.add("n", "Pollería", line()) } }.awaitAll()

            assertEquals(10, checkNotNull(store.current()).count)
        }

    @Test
    fun `un archivo corrupto se reemplaza por sin bolsa`() =
        runTest {
            file().writeText("{ esto no es json")
            val store = store()

            assertNull(store.current())
            store.add("n", "Pollería", line())
            assertEquals(1, checkNotNull(store.current()).count)
        }

    @Test
    fun `una bolsa guardada que rompe las reglas se lee como sin bolsa y se reemplaza al escribir`() =
        runTest {
            file().writeText(
                "{\"version\":1,\"businessId\":\"n\",\"businessName\":\"N\",\"lines\":[{\"itemId\":\"a\"," +
                    "\"name\":\"A\",\"basePrice\":\"1.005\",\"modifiers\":[],\"note\":null,\"quantity\":1," +
                    "\"imageUrl\":null}]}",
            )
            val store = store()

            assertNull(store.current())
            store.add("m", "Chifa", line())
            assertEquals("m", checkNotNull(store.current()).businessId)
        }

    @Test
    fun `la bolsa mas cara admitida se guarda, se lee exacta y se muestra entera`() =
        runTest {
            val store = store()
            val top = "99999999.99"
            val options = List(MAX_MODIFIERS) { CartModifier("o$it", "Extras", "Opción $it", BigDecimal(top)) }
            repeat(MAX_LINES) { store.add("n", "Pollería", line("p$it", top, MAX_QUANTITY, options)) }

            assertEquals(AddResult.Full, store.add("n", "Pollería", line("otro")))
            val cart = checkNotNull(store.current())
            assertEquals(MAX_LINES, cart.lines.size)
            assertEquals(BigDecimal("5249999999475.00"), cart.subtotal)
            val ui = cart.toUi(viewer = null) as CartUiState.Filled
            assertEquals("S/ 5,249,999,999,475.00", ui.subtotal.replace('\u00A0', ' '))
            assertEquals("S/ 104,999,999,989.50", ui.lines[0].total.replace('\u00A0', ' '))
        }

    @Test
    fun `un archivo con una opcion repetida se lee como sin bolsa aunque las otras lineas valgan`() =
        runTest {
            val queso = CartModifierSnapshot("queso", "Extras", "Queso", "2.50")
            val good = CartLineSnapshot("a", "Lomo", "10.00", emptyList(), null, 1, null)
            val bad = good.copy(itemId = "b", modifiers = listOf(queso, queso.copy(optionId = "QUESO")))
            writeSnapshot(CartSnapshot(businessId = "n", businessName = "Pollería", lines = listOf(good, bad)))

            assertNull(store().current())
        }

    @Test
    fun `clearIf vacia la bolsa solo si la condicion se cumple dentro de la escritura`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line())

            assertEquals(false, store.clearIf { false })
            assertEquals(1, checkNotNull(store.current()).lines.size)

            assertTrue(store.clearIf { true })
            assertNull(store.current())
        }

    @Test
    fun `clearIf con huella vacia solo la bolsa de esa huella`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line())
            val before = checkNotNull(store.current()).fingerprint()
            store.add("n", "Pollería", line(itemId = "otro"))

            assertEquals(false, store.clearIf(before) { true })
            assertEquals(2, checkNotNull(store.current()).lines.size)

            val now = checkNotNull(store.current()).fingerprint()
            assertTrue(store.clearIf(now) { true })
            assertNull(store.current())
        }

    @Test
    fun `dos cambios de cantidad a la vez suman los dos`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line(quantity = 2))
            val signature = checkNotNull(store.current()).lines.single().signature

            coroutineScope {
                launch { store.changeQuantity(signature, 1, null) }
                launch { store.changeQuantity(signature, 1, null) }
            }

            assertEquals(4, checkNotNull(store.current()).count)
        }

    @Test
    fun `el cambio de cantidad se queda dentro de 1 a MAX_QUANTITY`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line(quantity = 1))
            val signature = checkNotNull(store.current()).lines.single().signature

            store.changeQuantity(signature, -1, null)
            assertEquals(1, checkNotNull(store.current()).count)
            store.changeQuantity(signature, MAX_QUANTITY + 5, null)
            assertEquals(MAX_QUANTITY, checkNotNull(store.current()).count)
        }

    @Test
    fun `una bolsa reservada por otra cuenta no admite un plato suelto y queda intacta`() =
        runTest {
            val session = FakeSessionStore(SessionState.SignedIn("A"))
            val store = store(session.state)
            val first = store.add("n", "Pollería", line("a"), accountId = "A") as AddResult.Added
            store.reserve("A", first.cart.fingerprint()) { true }
            session.switchTo("B")
            val before = store.current()

            val result = store.add("n", "Pollería", line("b"), accountId = "B")

            assertEquals(AddResult.Foreign("Pollería"), result)
            assertEquals(before, store.current())
        }

    @Test
    fun `la cuenta que reservo si puede agregar un plato`() =
        runTest {
            val store = store(FakeSessionStore(SessionState.SignedIn("A")).state)
            val first = store.add("n", "Pollería", line("a"), accountId = "A") as AddResult.Added
            store.reserve("A", first.cart.fingerprint()) { true }

            assertTrue(store.add("n", "Pollería", line("b"), accountId = "A") is AddResult.Added)
            assertEquals(2, checkNotNull(store.current()).lines.size)
        }
}
