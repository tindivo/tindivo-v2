package com.tindivo.customer.feature.cart

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.support.NO_ACCOUNT_SESSION
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal

/**
 * La bolsa con la que una cuenta intentó enviar un pedido no pasa a otra: cada operación es un único `updateData` y la
 * reserva viaja en el mismo archivo que la bolsa.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CartStoreReservationTest {
    @get:Rule
    val folder = TemporaryFolder()

    private fun file() = File(folder.root, "tindivo_cart.json")

    private fun TestScope.storeOn(
        target: File = file(),
        session: StateFlow<SessionState> = NO_ACCOUNT_SESSION,
    ) = CartStore(
        testDataStore(
            serializer = CartSerializer,
            corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
            scope = CoroutineScope(UnconfinedTestDispatcher(testScheduler)),
            produceFile = { target },
        ),
        session,
    )

    private fun line(
        itemId: String = "plato",
        quantity: Int = 1,
    ) = CartLine(itemId, "Lomo", BigDecimal("12.50"), emptyList(), null, quantity, null)

    private fun cartOf(quantity: Int = 1) = Cart("n", "Pollería", listOf(line(quantity = quantity)))

    private val fingerprint = cartOf().fingerprint()

    private suspend fun CartStore.filled() = add("n", "Pollería", line())

    /** Lo que quedó escrito en el archivo, leído con el serializador real. */
    private suspend fun storedSnapshot(target: File = file()): CartSnapshot? =
        target.inputStream().use { CartSerializer.readFrom(it) }

    private suspend fun storedReservation() = storedSnapshot()?.reservation

    @Test
    fun `reserve sin bolsa o con otra huella da Changed y no escribe nada`() =
        runTest {
            val store = storeOn()
            assertEquals(ReserveResult.Changed, store.reserve("a", fingerprint) { true })

            store.filled()
            assertEquals(ReserveResult.Changed, store.reserve("a", cartOf(quantity = 2).fingerprint()) { true })
            assertNull(storedReservation())
        }

    @Test
    fun `reserve con la huella vigente da Reserved y es repetible por la misma cuenta`() =
        runTest {
            val store = storeOn()
            store.filled()

            assertEquals(ReserveResult.Reserved, store.reserve("a", fingerprint) { true })
            assertEquals(ReserveResult.Reserved, store.reserve("a", fingerprint) { true })
            assertEquals(CartReservation("a", fingerprint), storedReservation())
        }

    @Test
    fun `reserve con la bolsa reservada por otra cuenta da Foreign y la deja vacia en la misma escritura`() =
        runTest {
            val store = storeOn()
            store.filled()
            store.reserve("a", fingerprint) { true }

            assertEquals(ReserveResult.Foreign, store.reserve("b", fingerprint) { true })

            assertNull(store.current())
            assertNull(storedSnapshot())
        }

    @Test
    fun `reserve sin vigencia da Changed y no toca nada aunque la bolsa sea ajena o libre`() =
        runTest {
            val store = storeOn()
            store.filled()
            assertEquals(ReserveResult.Changed, store.reserve("b", fingerprint) { false })
            assertNull(storedReservation())

            store.reserve("a", fingerprint) { true }
            assertEquals(ReserveResult.Changed, store.reserve("b", fingerprint) { false })

            assertEquals(1, checkNotNull(store.current()).count)
            assertEquals(CartReservation("a", fingerprint), storedReservation())
        }

    @Test
    fun `discardForeign sin vigencia no toca nada y da false`() =
        runTest {
            val store = storeOn()
            store.filled()
            store.reserve("a", fingerprint) { true }

            assertFalse(store.discardForeign("b") { false })

            assertEquals(1, checkNotNull(store.current()).count)
            assertEquals(CartReservation("a", fingerprint), storedReservation())
        }

    @Test
    fun `la reserva queda en el archivo y otra instancia que parte de ese archivo la respeta`() =
        runTest {
            val first = storeOn()
            first.filled()
            first.reserve("a", fingerprint) { true }
            assertTrue(file().readText().contains("\"reservation\""))
            val saved = checkNotNull(storedSnapshot())

            // Una copia del archivo escrito: así hay un solo DataStore vivo por archivo.
            val copy = File(folder.root, "copia_de_la_bolsa.json")
            copy.outputStream().use { CartSerializer.writeTo(saved, it) }
            val reopened = storeOn(copy)

            assertEquals(ReserveResult.Reserved, reopened.reserve("a", fingerprint) { true })
            assertEquals(ReserveResult.Foreign, reopened.reserve("b", fingerprint) { true })
            assertNull(reopened.current())
        }

    @Test
    fun `una bolsa guardada antes sin el campo reservation se lee igual y se puede reservar`() =
        runTest {
            file().writeText(
                "{\"version\":1,\"businessId\":\"n\",\"businessName\":\"Pollería\",\"lines\":[{\"itemId\":\"plato\"," +
                    "\"name\":\"Lomo\",\"basePrice\":\"12.50\",\"modifiers\":[],\"note\":null,\"quantity\":1," +
                    "\"imageUrl\":null}]}",
            )
            val store = storeOn()

            assertEquals(1, checkNotNull(store.current()).count)
            assertEquals(ReserveResult.Reserved, store.reserve("a", fingerprint) { true })
            assertEquals(CartReservation("a", fingerprint), storedReservation())
        }

    @Test
    fun `editar la bolsa conserva la reserva, pero solo vale para la huella que se reservo`() =
        runTest {
            val store = storeOn()
            store.filled()
            store.reserve("a", fingerprint) { true }
            val signature = checkNotNull(store.current()).lines.single().signature

            store.setQuantity(signature, 2, null)
            assertEquals(CartReservation("a", fingerprint), storedReservation())
            // La versión nueva no es ajena: B la puede reservar y no se le descarta.
            assertFalse(store.discardForeign("b") { true })
            assertEquals(ReserveResult.Reserved, store.reserve("b", cartOf(quantity = 2).fingerprint()) { true })
            assertEquals(CartReservation("b", cartOf(quantity = 2).fingerprint()), storedReservation())
        }

    @Test
    fun `editar y deshacer la edicion deja la bolsa de nuevo ajena`() =
        runTest {
            val store = storeOn()
            store.filled()
            store.reserve("a", fingerprint) { true }
            val signature = checkNotNull(store.current()).lines.single().signature

            store.setQuantity(signature, 2, null)
            store.setQuantity(signature, 1, null)

            assertTrue(store.discardForeign("b") { true })
            assertNull(store.current())
        }

    @Test
    fun `agregar y quitar un plato conservan la reserva y deshacerlo vuelve a ser ajena`() =
        runTest {
            val store = storeOn(session = FakeSessionStore(SessionState.SignedIn("a")).state)
            store.filled()
            store.reserve("a", fingerprint) { true }

            store.add("n", "Pollería", line(itemId = "otro"), accountId = "a")
            assertEquals(CartReservation("a", fingerprint), storedReservation())
            val other = checkNotNull(store.current()).lines.first { it.itemId == "otro" }
            store.remove(other.signature, "a")

            assertEquals(ReserveResult.Foreign, store.reserve("b", fingerprint) { true })
        }

    @Test
    fun `replace pierde la reserva porque es otra bolsa`() =
        runTest {
            val store = storeOn()
            store.filled()
            store.reserve("a", fingerprint) { true }

            store.replace("n", "Pollería", line())

            assertNull(storedReservation())
            assertEquals(ReserveResult.Reserved, store.reserve("b", fingerprint) { true })
        }

    @Test
    fun `clear pierde la reserva`() =
        runTest {
            val store = storeOn()
            store.filled()
            store.reserve("a", fingerprint) { true }

            store.clear(null, fingerprint)
            store.filled()

            assertNull(storedReservation())
        }

    @Test
    fun `consume vacia solo con la huella vigente y la reserva de esa cuenta`() =
        runTest {
            val store = storeOn()
            store.filled()
            store.reserve("a", fingerprint) { true }

            store.consume("a", cartOf(quantity = 2).fingerprint())
            assertEquals(1, checkNotNull(store.current()).count)
            assertEquals(CartReservation("a", fingerprint), storedReservation())

            store.consume("a", fingerprint)
            assertNull(store.current())
        }

    @Test
    fun `consume con otra cuenta o sin reserva no vacia`() =
        runTest {
            val store = storeOn()
            store.filled()

            store.consume("a", fingerprint) // sin reserva
            assertEquals(1, checkNotNull(store.current()).count)

            store.reserve("a", fingerprint) { true }
            store.consume("b", fingerprint) // reservada por otra cuenta
            assertEquals(1, checkNotNull(store.current()).count)
            assertEquals(CartReservation("a", fingerprint), storedReservation())
        }

    @Test
    fun `consume sin bolsa no hace nada`() =
        runTest {
            val store = storeOn()

            store.consume("a", fingerprint)

            assertNull(store.current())
        }

    @Test
    fun `discardForeign no toca la bolsa de su dueno ni la que nadie reservo`() =
        runTest {
            val store = storeOn()
            store.filled()
            assertFalse(store.discardForeign("a") { true })

            store.reserve("a", fingerprint) { true }
            assertFalse(store.discardForeign("a") { true })

            assertEquals(1, checkNotNull(store.current()).count)
            assertEquals(CartReservation("a", fingerprint), storedReservation())
        }

    @Test
    fun `discardForeign vacia la bolsa reservada por otra cuenta`() =
        runTest {
            val store = storeOn()
            store.filled()
            store.reserve("a", fingerprint) { true }

            assertTrue(store.discardForeign("b") { true })

            assertNull(store.current())
        }
}
