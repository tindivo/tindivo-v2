package com.tindivo.customer.feature.deleteaccount

import com.tindivo.customer.feature.cart.AddAllResult
import com.tindivo.customer.feature.cart.CartLine
import com.tindivo.customer.feature.cart.CartSnapshot
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigDecimal

/**
 * La bolsa que A repuso con «Volver a pedir» lleva su dueño: al borrar la cuenta se borra siempre, aunque la sesión ya
 * esté cerrada, el proceso haya muerto o haya entrado otra persona (H1 de la revisión; §5-bis de Fable).
 */
@OptIn(ExperimentalCoroutinesApi::class)
internal class DeletedAccountOwnedBagTest : DeleteAccountHarness() {
    private fun reorderedLine() = CartLine("pollo", "Pollo", BigDecimal("12.50"), emptyList(), null, 1, null)

    /** A repone su bolsa con «Volver a pedir» (con dueño). */
    private suspend fun reorderAsA() {
        val result = cartStore.addAll("negocio", "Pollería", listOf(reorderedLine()), false, A) { true }
        assertEquals(AddAllResult.Added, result)
        assertEquals(A, raw()?.owner)
    }

    private suspend fun raw(): CartSnapshot? = cartData.data.first()

    /** Como al reabrir la app: una limpieza nueva que comparte con la anterior solo lo que está en disco. */
    private fun TestScope.reopen(): DeletedAccountCleanup {
        val next = cleanup(session)
        next.start()
        runCurrent()
        return next
    }

    @Test
    fun `A repone, borra su cuenta y al terminar la bolsa de disco esta vacia`() =
        runTest {
            reorderAsA()
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(DeletePhase.Deleted, vm.state.value.phase)
            assertNull(raw())
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `el proceso muere antes de la etapa de la bolsa y al reabrir con la sesion cerrada se vacia`() =
        runTest {
            reorderAsA()
            session.switchToSignedOut()
            journal.entries = listOf(PendingCleanup(A))

            reopen()

            assertNull(raw())
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `si purgar la bolsa falla la cuenta sigue en el diario y el siguiente intento la vacia`() =
        runTest {
            reorderAsA()
            cartData.failWrites = true
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertNotNull(raw())
            assertTrue("la cuenta sigue apuntada", journal.entries.any { it.accountId == A })

            cartData.failWrites = false
            reopen()

            assertNull(raw())
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `si purgar falla la bolsa sin dueno se vacia igual en esa pasada y la cuenta sigue en el diario`() =
        runTest {
            fillCart()
            cartData.failNextWrites = 1
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertNull("el clearIf se intentó aunque purgar falló", raw())
            assertTrue("la cuenta sigue apuntada", journal.entries.any { it.accountId == A })

            reopen()

            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `entra B antes de la etapa de la bolsa y la bolsa de A se borra igual`() =
        runTest {
            reorderAsA()
            session.switchTo(B)
            journal.entries = listOf(PendingCleanup(A))

            reopen()

            assertNull(raw())
        }

    @Test
    fun `entra B antes de la etapa de la bolsa y su bolsa sin dueno no se toca`() =
        runTest {
            session.switchTo(B)
            fillCart()
            val before = raw()
            journal.entries = listOf(PendingCleanup(A))

            reopen()

            assertEquals(before, raw())
            assertNull(before?.owner)
        }
}
