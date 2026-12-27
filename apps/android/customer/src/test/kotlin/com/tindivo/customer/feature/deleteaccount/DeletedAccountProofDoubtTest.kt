package com.tindivo.customer.feature.deleteaccount

import com.tindivo.customer.feature.orders.ProofDoubt
import com.tindivo.customer.feature.orders.ProofDoubts
import com.tindivo.customer.feature.orders.ProofDoubtsSnapshot
import com.tindivo.customer.feature.orders.ProofRecord
import com.tindivo.customer.feature.orders.SettledOrder
import com.tindivo.customer.feature.orders.UnsavedOrder
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.util.UUID

/** C1D-003: al borrar la cuenta A se van también sus capturas inciertas (`tindivo_proof_doubts.json`), no las de B. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class DeletedAccountProofDoubtTest : DeleteAccountHarness() {
    private val ofA = ProofDoubt(A, "pedido-1", attempt = 0)
    private val ofB = ProofDoubt(B, "pedido-2", attempt = 1)

    @Test
    fun `borrar A quita sus capturas inciertas y deja las de B`() =
        runTest {
            proofDoubts.data.value = ProofDoubtsSnapshot(doubts = listOf(ofA, ofB, ofA.copy(orderId = "pedido-3")))
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(listOf(ofB), proofDoubts.data.value.doubts)
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `con el disco roto A queda pendiente y al reabrir se sueltan`() =
        runTest {
            proofDoubts.data.value = ProofDoubtsSnapshot(doubts = listOf(ofA, ofB))
            flakyProofDoubts.failWrites = true
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)
            assertEquals(listOf(PendingCleanup(A)), journal.entries)

            flakyProofDoubts.failWrites = false
            cleanup().start()
            runCurrent()

            assertEquals(listOf(ofB), proofDoubts.data.value.doubts)
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    /** C1D-005: con el registro perdido, lo aclarado también nombra a la cuenta. La marca no es de nadie y sigue. */
    @Test
    fun `con el registro perdido se van tambien los pedidos aclarados de A, y las demas cuentas siguen protegidas`() =
        runTest {
            val settled = listOf(SettledOrder(A, "pedido-1"), SettledOrder(B, "pedido-2"))
            val unsaved = listOf(UnsavedOrder(A, "pedido-3"), UnsavedOrder(B, "pedido-4"))
            proofDoubts.data.value =
                ProofDoubtsSnapshot(doubts = listOf(ofA), lost = true, settled = settled, unsaved = unsaved)
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            val left =
                ProofDoubtsSnapshot(
                    lost = true,
                    settled = listOf(SettledOrder(B, "pedido-2")),
                    unsaved = listOf(UnsavedOrder(B, "pedido-4")),
                )
            assertEquals(left, proofDoubts.data.value)
        }

    @Test
    fun `borrar A olvida tambien la captura que solo consta en memoria porque no se pudo anotar`() =
        runTest {
            val doubts = ProofDoubts(flakyProofDoubts)
            val order = UUID.randomUUID()
            flakyProofDoubts.failWrites = true
            for (account in listOf(A, B)) {
                val failure = runCatching { doubts.remember(ProofDoubt(account, "$order", attempt = 0)) { true } }
                assertTrue(failure.exceptionOrNull() is IOException)
            }
            flakyProofDoubts.failWrites = false

            doubts.forgetAccount(A)

            assertEquals(ProofRecord.Clear, doubts.open(A, order))
            assertEquals(ProofRecord.Tried(0), doubts.open(B, order))
            assertEquals(listOf(UnsavedOrder(B, "$order")), proofDoubts.data.value.unsaved)
        }

    @Test
    fun `lo que se aclara despues de cerrar la sesion no vuelve a anotar la cuenta borrada`() =
        runTest {
            proofDoubts.data.value = ProofDoubtsSnapshot(lost = true)
            val doubts = ProofDoubts(proofDoubts)

            doubts.settle(A, UUID.randomUUID()) { false }
            doubts.notPaidYet(A, UUID.randomUUID()) { false }
            doubts.open(A, UUID.randomUUID(), unsaved = 0) { false }

            assertEquals(emptyList<UnsavedOrder>(), proofDoubts.data.value.unsaved)
            assertEquals(emptyList<SettledOrder>(), proofDoubts.data.value.settled)
        }

    /** Hilt no se monta en estas pruebas: que la app la aporte de verdad al conjunto del borrado se mira en el módulo. */
    @Test
    fun `la app aporta las capturas inciertas a la limpieza de la cuenta`() {
        val module = File("src/main/kotlin/com/tindivo/customer/di/PrepayModule.kt").readText()
        val provider = Regex("""@Provides\s+@IntoSet\s+fun \w+\(doubts: ProofDoubts\): AccountScopedData = doubts""")

        assertEquals(1, provider.findAll(module).count())
    }
}
