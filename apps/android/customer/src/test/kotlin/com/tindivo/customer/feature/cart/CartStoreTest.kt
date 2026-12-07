package com.tindivo.customer.feature.cart

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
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

    private fun TestScope.store(file: File = file()) =
        CartStore(
            testDataStore(
                serializer = CartSerializer,
                corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                scope = CoroutineScope(UnconfinedTestDispatcher(testScheduler)),
                produceFile = { file },
            ),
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
            assertNull(store().cart.first())
        }

    @Test
    fun `agregar escribe los importes del archivo como cadena`() =
        runTest {
            val result = store().add("n", "Pollería", line(quantity = 2), accountId = null)

            assertTrue(result is AddResult.Added)
            val text = file().readText()
            assertTrue(text, text.contains("\"basePrice\":\"12.50\""))
        }

    @Test
    fun `la misma firma suma y un plato de otro negocio no toca la bolsa`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line(quantity = 2), accountId = null)
            store.add("n", "Pollería", line(quantity = 3), accountId = null)
            val other = store.add("m", "Chifa", line(itemId = "arroz"), accountId = null)

            assertEquals(AddResult.OtherBusiness("Pollería"), other)
            val cart = checkNotNull(store.cart.first())
            assertEquals(5, cart.count)
            assertEquals("n", cart.businessId)
        }

    @Test
    fun `replace empieza una bolsa nueva del otro negocio`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line(), accountId = null)
            store.replace("m", "Chifa", line(itemId = "arroz"))

            val cart = checkNotNull(store.cart.first())
            assertEquals("Chifa", cart.businessName)
            assertEquals(listOf("arroz"), cart.lines.map { it.itemId })
        }

    @Test
    fun `cambiar la cantidad, quitar y vaciar`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line("a"), accountId = null)
            store.add("n", "Pollería", line("b"), accountId = null)
            val signature = checkNotNull(store.cart.first()).lines[0].signature

            store.setQuantity(signature, 4)
            assertEquals(5, checkNotNull(store.cart.first()).count)

            store.remove(signature)
            assertEquals(listOf("b"), checkNotNull(store.cart.first()).lines.map { it.itemId })

            store.remove(checkNotNull(store.cart.first()).lines.single().signature)
            assertNull(store.cart.first())

            store.add("n", "Pollería", line(), accountId = null)
            store.clear()
            assertNull(store.cart.first())
        }

    @Test
    fun `dos agregados a la vez no se pisan`() =
        runTest {
            val store = store()
            List(10) { async { store.add("n", "Pollería", line(), accountId = null) } }.awaitAll()

            assertEquals(10, checkNotNull(store.cart.first()).count)
        }

    @Test
    fun `un archivo corrupto se reemplaza por sin bolsa`() =
        runTest {
            file().writeText("{ esto no es json")
            val store = store()

            assertNull(store.cart.first())
            store.add("n", "Pollería", line(), accountId = null)
            assertEquals(1, checkNotNull(store.cart.first()).count)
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

            assertNull(store.cart.first())
            store.add("m", "Chifa", line(), accountId = null)
            assertEquals("m", checkNotNull(store.cart.first()).businessId)
        }

    @Test
    fun `la bolsa mas cara admitida se guarda, se lee exacta y se muestra entera`() =
        runTest {
            val store = store()
            val top = "99999999.99"
            val options = List(MAX_MODIFIERS) { CartModifier("o$it", "Extras", "Opción $it", BigDecimal(top)) }
            repeat(MAX_LINES) { store.add("n", "Pollería", line("p$it", top, MAX_QUANTITY, options), accountId = null) }

            assertEquals(AddResult.Full, store.add("n", "Pollería", line("otro"), accountId = null))
            val cart = checkNotNull(store.cart.first())
            assertEquals(MAX_LINES, cart.lines.size)
            assertEquals(BigDecimal("5249999999475.00"), cart.subtotal)
            val ui = cart.toUi() as CartUiState.Filled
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

            assertNull(store().cart.first())
        }

    @Test
    fun `clearIf vacia la bolsa solo si la condicion se cumple dentro de la escritura`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line(), accountId = null)

            assertEquals(false, store.clearIf { false })
            assertEquals(1, checkNotNull(store.cart.first()).lines.size)

            assertTrue(store.clearIf { true })
            assertNull(store.cart.first())
        }

    @Test
    fun `clearIf con huella vacia solo la bolsa de esa huella`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line(), accountId = null)
            val before = checkNotNull(store.cart.first()).fingerprint()
            store.add("n", "Pollería", line(itemId = "otro"), accountId = null)

            assertEquals(false, store.clearIf(before) { true })
            assertEquals(2, checkNotNull(store.cart.first()).lines.size)

            val now = checkNotNull(store.cart.first()).fingerprint()
            assertTrue(store.clearIf(now) { true })
            assertNull(store.cart.first())
        }

    @Test
    fun `dos cambios de cantidad a la vez suman los dos`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line(quantity = 2), accountId = null)
            val signature = checkNotNull(store.cart.first()).lines.single().signature

            coroutineScope {
                launch { store.changeQuantity(signature, 1) }
                launch { store.changeQuantity(signature, 1) }
            }

            assertEquals(4, checkNotNull(store.cart.first()).count)
        }

    @Test
    fun `el cambio de cantidad se queda dentro de 1 a MAX_QUANTITY`() =
        runTest {
            val store = store()
            store.add("n", "Pollería", line(quantity = 1), accountId = null)
            val signature = checkNotNull(store.cart.first()).lines.single().signature

            store.changeQuantity(signature, -1)
            assertEquals(1, checkNotNull(store.cart.first()).count)
            store.changeQuantity(signature, MAX_QUANTITY + 5)
            assertEquals(MAX_QUANTITY, checkNotNull(store.cart.first()).count)
        }

    @Test
    fun `una bolsa reservada por otra cuenta no admite un plato suelto y queda intacta`() =
        runTest {
            val store = store()
            val first = store.add("n", "Pollería", line("a"), accountId = null) as AddResult.Added
            store.reserve("A", first.cart.fingerprint()) { true }
            val before = store.cart.first()

            val result = store.add("n", "Pollería", line("b"), accountId = "B")

            assertEquals(AddResult.Foreign("Pollería"), result)
            assertEquals(before, store.cart.first())
        }

    @Test
    fun `la cuenta que reservo si puede agregar un plato`() =
        runTest {
            val store = store()
            val first = store.add("n", "Pollería", line("a"), accountId = null) as AddResult.Added
            store.reserve("A", first.cart.fingerprint()) { true }

            assertTrue(store.add("n", "Pollería", line("b"), accountId = "A") is AddResult.Added)
            assertEquals(2, checkNotNull(store.cart.first()).lines.size)
        }
}
