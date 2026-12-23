package com.tindivo.customer.feature.deleteaccount

import com.tindivo.customer.feature.cart.CartReservation
import com.tindivo.customer.feature.cart.CartSnapshot
import com.tindivo.customer.feature.cart.ReserveResult
import com.tindivo.customer.feature.cart.fingerprint
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Lote C3 (Codex, Ronda 1): la bolsa sin dueño guarda en su reserva el identificador de la cuenta que intentó enviarla.
 * Borrada esa cuenta, su identificador no se queda en el archivo de la bolsa, aunque la bolsa ya no sea suya para vaciarla.
 */
@OptIn(ExperimentalCoroutinesApi::class)
internal class DeletedAccountReservedBagTest : DeleteAccountHarness() {
    private suspend fun raw(): CartSnapshot? = cartData.data.first()

    private fun onDisk(): String {
        val file = File(folder.root, "tindivo_cart.json")
        return if (file.exists()) file.readText() else ""
    }

    /** Una bolsa armada desde la carta (sin dueño) con la que [account] intentó enviar su pedido. */
    private suspend fun reservedBy(account: String) {
        fillCart()
        val fingerprint = checkNotNull(cart()).fingerprint()
        assertEquals(ReserveResult.Reserved, cartStore.reserve(account, fingerprint) { true })
        assertNull(raw()?.owner)
        assertTrue(onDisk().contains(account))
    }

    private fun TestScope.reopen() {
        cleanup(session).start()
        runCurrent()
    }

    @Test
    fun `si B entra durante el borrado, el identificador de A no se queda en la reserva de la bolsa`() =
        runTest {
            reservedBy(A)
            duringRequest = { session.switchTo(B) }
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertFalse("A sigue en el archivo de la bolsa", onDisk().contains(A))
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `al retomar en otro proceso la bolsa que A intento enviar se borra con su reserva`() =
        runTest {
            reservedBy(A)
            session.switchToSignedOut()
            journal.entries = listOf(PendingCleanup(A))

            reopen()

            // Es la bolsa del pedido de A: a cualquier otra cuenta el checkout ya se la descartaría.
            assertNull(raw())
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `una bolsa editada despues del intento de A se conserva sin el identificador de A`() =
        runTest {
            reservedBy(A)
            fillCart()
            val edited = checkNotNull(cart()).fingerprint()
            session.switchToSignedOut()
            journal.entries = listOf(PendingCleanup(A))

            reopen()

            assertEquals(edited, cart()?.fingerprint())
            assertNull(raw()?.reservation)
            assertFalse(onDisk().contains(A))
        }

    @Test
    fun `borrar A no toca la reserva de otra cuenta`() =
        runTest {
            session.switchTo(B)
            reservedBy(B)
            val before = raw()
            journal.entries = listOf(PendingCleanup(A))

            reopen()

            assertEquals(CartReservation(B, checkNotNull(cart()).fingerprint()), raw()?.reservation)
            assertEquals(before, raw())
        }

    @Test
    fun `si la bolsa no se puede escribir, A sigue en el diario hasta que su reserva se borre`() =
        runTest {
            reservedBy(A)
            session.switchToSignedOut()
            journal.entries = listOf(PendingCleanup(A))
            cartData.failWrites = true

            reopen()

            assertTrue(onDisk().contains(A))
            assertEquals(listOf(PendingCleanup(A)), journal.entries)

            cartData.failWrites = false
            reopen()

            assertFalse(onDisk().contains(A))
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }
}
