package com.tindivo.customer.feature.cart

import androidx.datastore.core.DataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.isSignedInAs
import com.tindivo.customer.session.signedInAccount
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal

/**
 * Una bolsa repuesta por A y oculta para B: cada operación la deja como está, con la firma y la huella REALES de esa
 * bolsa y una reserva ya hecha (si no, una operación sin guarda también pasaría: no encontraría nada que tocar). Y
 * [CartStore.purgeOwnedBy], la única que sí la vacía (CAX-001, §5 y §5-bis de Fable).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CartStoreOwnerGuardTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val session = FakeSessionStore()
    private lateinit var disk: DataStore<CartSnapshot?>
    private lateinit var cart: CartStore
    private lateinit var signature: String
    private lateinit var fingerprint: String

    private fun TestScope.open() {
        disk =
            testDataStore(
                serializer = CartSerializer,
                corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                scope = CoroutineScope(UnconfinedTestDispatcher(testScheduler)),
                produceFile = { File(folder.root, "tindivo_cart.json") },
            )
        cart = CartStore(disk, session.state)
    }

    private fun line(id: String) = CartLine(id, id, BigDecimal("10.00"), emptyList(), null, 1, null)

    private suspend fun raw(): CartSnapshot? = disk.data.first()

    /** A repone y reserva su bolsa; después entra B: la bolsa de A sigue en disco, oculta. Devuelve lo guardado. */
    private suspend fun hiddenBagOfA(): CartSnapshot {
        val replaced = cart.addAll("biz-a", "Pollería", listOf(line("pollo")), false, USER_A) { true }
        assertEquals(AddAllResult.Added, replaced)
        val bag = checkNotNull(cart.current())
        signature = bag.lines.single().signature
        fingerprint = bag.fingerprint()
        assertEquals(ReserveResult.Reserved, cart.reserve(USER_A, fingerprint) { true })
        session.switchTo(USER_B)
        return checkNotNull(raw())
    }

    @Test
    fun `setQuantity de B no toca la bolsa oculta de A`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()

            cart.setQuantity(signature, 3, USER_B)

            assertEquals(hidden, raw())
        }

    @Test
    fun `remove de B no toca la bolsa oculta de A`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()

            cart.remove(signature, USER_B)

            assertEquals(hidden, raw())
        }

    @Test
    fun `clear de B no toca la bolsa oculta de A`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()

            cart.clear(USER_B, fingerprint)

            assertEquals(hidden, raw())
        }

    @Test
    fun `clearIf de B no toca la bolsa oculta de A, con su huella y sin ella`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()

            assertEquals(false, cart.clearIf(fingerprint) { true })
            assertEquals(false, cart.clearIf { true })

            assertEquals(hidden, raw())
        }

    @Test
    fun `reserve de B da Changed y no toca la bolsa oculta de A`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()

            assertEquals(ReserveResult.Changed, cart.reserve(USER_B, fingerprint) { true })

            assertEquals(hidden, raw())
        }

    @Test
    fun `changeQuantity de B no toca la bolsa oculta de A`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()

            cart.changeQuantity(signature, 1, USER_B)

            assertEquals(hidden, raw())
        }

    @Test
    fun `changeQuantity de A conserva el dueno y la reserva de su bolsa`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()
            session.switchTo(USER_A)

            cart.changeQuantity(signature, 1, USER_A)

            val edited = checkNotNull(raw())
            assertEquals(2, edited.lines.single().quantity)
            assertEquals(USER_A, edited.owner)
            assertEquals(hidden.reservation, edited.reservation)
        }

    @Test
    fun `el pedido de A que termina con la sesion de B vacia la bolsa de A`() =
        runTest {
            open()
            hiddenBagOfA()

            cart.consume(USER_A, fingerprint)

            assertNull(raw())
        }

    @Test
    fun `consume de B, o de A con otra huella, no toca la bolsa oculta de A`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()

            cart.consume(USER_B, fingerprint)
            cart.consume(USER_A, "otra")

            assertEquals(hidden, raw())
        }

    @Test
    fun `discardForeign de B no toca la bolsa oculta de A aunque tenga una reserva de otra cuenta`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()

            assertEquals(false, cart.discardForeign(USER_B) { true })

            assertEquals(hidden, raw())
        }

    @Test
    fun `B agrega un plato y la bolsa de A se reemplaza, y A al volver ve la de B`() =
        runTest {
            open()
            hiddenBagOfA()

            cart.add("biz-b", "Cevichería", line("ceviche"))

            val written = checkNotNull(raw())
            assertEquals(listOf("ceviche"), written.lines.map { it.itemId })
            assertNull(written.owner)
            assertNull(written.reservation)
            session.switchTo(USER_A)
            assertEquals(
                listOf("ceviche"),
                cart
                    .current()
                    ?.lines
                    ?.map { it.itemId },
            )
        }

    @Test
    fun `purgeOwnedBy vacia la bolsa de A con la sesion cerrada`() =
        runTest {
            open()
            hiddenBagOfA()
            session.switchToSignedOut()

            cart.purgeOwnedBy(USER_A)

            assertNull(raw())
        }

    @Test
    fun `purgeOwnedBy con otro dueno o sin dueno no toca nada`() =
        runTest {
            open()
            val hidden = hiddenBagOfA()

            cart.purgeOwnedBy(USER_B)
            assertEquals(hidden, raw())

            cart.add("biz-b", "Cevichería", line("ceviche"))
            val ownerless = raw()
            cart.purgeOwnedBy(USER_A)
            assertEquals(ownerless, raw())
        }

    @Test
    fun `purgeOwnedBy con la sesion de B abierta vacia la bolsa de A y B no ve nada en ninguna emision`() =
        runTest {
            open()
            hiddenBagOfA()
            assertTrue(session.isSignedInAs(USER_B))
            val seen = mutableListOf<Cart?>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                cart.cart.collect {
                    seen +=
                        it.openFor(session.state.value.signedInAccount())
                }
            }
            runCurrent()

            cart.purgeOwnedBy(USER_A)
            runCurrent()

            assertNull(raw())
            assertTrue(seen.toString(), seen.all { it == null })
        }

    private companion object {
        const val USER_A = "user-1"
        const val USER_B = "user-2"
    }
}
