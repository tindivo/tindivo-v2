package com.tindivo.customer.feature.deleteaccount

import com.tindivo.customer.feature.orders.ProofDoubt
import com.tindivo.customer.feature.orders.ProofDoubtsSnapshot
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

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

    /** Hilt no se monta en estas pruebas: que la app la aporte de verdad al conjunto del borrado se mira en el módulo. */
    @Test
    fun `la app aporta las capturas inciertas a la limpieza de la cuenta`() {
        val module = File("src/main/kotlin/com/tindivo/customer/di/PrepayModule.kt").readText()
        val provider = Regex("""@Provides\s+@IntoSet\s+fun \w+\(doubts: ProofDoubts\): AccountScopedData = doubts""")

        assertEquals(1, provider.findAll(module).count())
    }
}
