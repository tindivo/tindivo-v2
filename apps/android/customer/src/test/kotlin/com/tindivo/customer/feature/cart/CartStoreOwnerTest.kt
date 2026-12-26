package com.tindivo.customer.feature.cart

import androidx.datastore.core.DataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.isSignedInAs
import com.tindivo.customer.session.signedInAccount
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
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

/** Un [DataStore] que se detiene DENTRO de `updateData`, ya evaluado todo lo de la escritura y antes de devolverla. */
private class GatedDataStore(
    private val delegate: DataStore<CartSnapshot?>,
) : DataStore<CartSnapshot?> {
    val entered = CompletableDeferred<Unit>()
    val release = CompletableDeferred<Unit>()
    var gateOn = false

    override val data: Flow<CartSnapshot?> = delegate.data

    override suspend fun updateData(transform: suspend (t: CartSnapshot?) -> CartSnapshot?): CartSnapshot? =
        delegate.updateData { current ->
            val next = transform(current)
            if (gateOn) {
                entered.complete(Unit)
                release.await()
            }
            next
        }
}

/**
 * La bolsa que repone «Volver a pedir» tiene dueño ([CartSnapshot.owner]): para otra cuenta, o un invitado, es «no hay
 * bolsa»; no se borra, y si la dueña vuelve la ve entera. Decisión de Fable §5 (CAX-001 de Codex).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CartStoreOwnerTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val session = FakeSessionStore()
    private lateinit var disk: DataStore<CartSnapshot?>
    private lateinit var gated: GatedDataStore
    private lateinit var cart: CartStore

    private fun TestScope.open() {
        disk =
            testDataStore(
                serializer = CartSerializer,
                corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                scope = CoroutineScope(UnconfinedTestDispatcher(testScheduler)),
                produceFile = { File(folder.root, "tindivo_cart.json") },
            )
        gated = GatedDataStore(disk)
        cart = CartStore(gated, session.state)
    }

    private fun line(
        id: String,
        name: String = id,
    ) = CartLine(id, name, BigDecimal("10.00"), emptyList(), null, 1, null)

    private suspend fun addAllAsA(replace: Boolean) =
        cart.addAll("biz-a", "Pollería", listOf(line("pollo")), replace, USER_A) { session.isSignedInAs(USER_A) }

    private suspend fun raw(): CartSnapshot? = disk.data.first()

    /** B (o nadie) entra con la escritura de A ya evaluada y detenida; se recogen TODAS las emisiones de la bolsa. */
    private fun TestScope.raceThen(
        replace: Boolean,
        change: () -> Unit,
    ): List<Cart?> {
        gated.gateOn = true
        val seen = mutableListOf<Cart?>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            cart.cart.collect {
                seen +=
                    it.openFor(session.state.value.signedInAccount())
            }
        }
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { addAllAsA(replace) }
        runCurrent()
        change()
        gated.release.complete(Unit)
        runCurrent()
        return seen.toList()
    }

    @Test
    fun `entra B con la escritura de A detenida y sin reemplazar, B no ve esas lineas en ninguna emision`() =
        runTest {
            open()
            val seen = raceThen(replace = false) { session.switchTo(USER_B) }

            assertTrue(seen.toString(), seen.all { it == null })
            assertNull(cart.current())
            assertEquals(USER_A, raw()?.owner)
        }

    @Test
    fun `entra B con la escritura de A detenida y reemplazando, B no ve esas lineas en ninguna emision`() =
        runTest {
            open()
            // Una bolsa previa sin dueño: así la carrera con `replace` no parte de una bolsa vacía.
            cart.add("biz-x", "Otro", line("previa"))
            val seen = raceThen(replace = true) { session.switchTo(USER_B) }

            assertTrue(seen.toString(), seen.none { it?.lines?.any { l -> l.itemId == "pollo" } == true })
            assertEquals(USER_A, raw()?.owner)
            assertNull(cart.current())
        }

    @Test
    fun `se cierra la sesion con la escritura de A detenida, el invitado no ve esas lineas`() =
        runTest {
            open()
            val seen = raceThen(replace = false) { session.switchToSignedOut() }

            assertTrue(seen.toString(), seen.all { it == null })
            assertNull(cart.current())
        }

    @Test
    fun `cuando A vuelve a entrar ve su bolsa entera`() =
        runTest {
            open()
            raceThen(replace = false) { session.switchTo(USER_B) }

            session.switchTo(USER_A)

            assertEquals(
                listOf("pollo"),
                cart
                    .current()
                    ?.lines
                    ?.map { it.itemId },
            )
        }

    @Test
    fun `sin carrera, A repone la bolsa, sale y entra B, B no la ve`() =
        runTest {
            open()
            addAllAsA(replace = false)
            assertEquals(
                1,
                cart
                    .current()
                    ?.lines
                    ?.size,
            )

            session.switchTo(USER_B)

            assertNull(cart.current())
        }

    @Test
    fun `una bolsa armada desde la carta no tiene dueno y la ve quien entra despues`() =
        runTest {
            open()
            session.switchToSignedOut()
            cart.add("biz-a", "Pollería", line("pollo"))
            assertNull(raw()?.owner)

            session.switchTo(USER_A)

            assertEquals(
                listOf("pollo"),
                cart
                    .current()
                    ?.lines
                    ?.map { it.itemId },
            )
        }

    @Test
    fun `editar la bolsa propia conserva el dueno`() =
        runTest {
            open()
            addAllAsA(replace = false)
            val signature =
                checkNotNull(cart.current()) { "La bolsa de A debía seguir ahí" }
                    .lines
                    .single()
                    .signature

            cart.setQuantity(signature, 2, USER_A)

            assertEquals(USER_A, raw()?.owner)
        }

    @Test
    fun `un archivo guardado sin el campo dueno se lee igual`() =
        runTest {
            val out = java.io.ByteArrayOutputStream()
            CartSerializer.writeTo(
                CartSnapshot(
                    businessId = "biz-a",
                    businessName = "Pollería",
                    lines = listOf(CartLineSnapshot("pollo", "pollo", "10.00", emptyList(), null, 1, null)),
                ),
                out,
            )
            val oldFormat = out.toString(Charsets.UTF_8).replace(",\"owner\":null", "")
            assertTrue(oldFormat, !oldFormat.contains("owner"))

            val read = CartSerializer.readFrom(oldFormat.byteInputStream())

            assertNull(read?.owner)
            assertEquals("biz-a", read?.businessId)
        }

    private companion object {
        const val USER_A = "user-1"
        const val USER_B = "user-2"
    }
}
