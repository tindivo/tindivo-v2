package com.tindivo.customer.feature.deleteaccount

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Lote C3 (Codex, Ronda 1): si falla la primera escritura del diario y además otra etapa, lo pendiente no se puede quedar
 * solo en memoria: el proceso moriría con ello y nadie lo retomaría.
 */
@OptIn(ExperimentalCoroutinesApi::class)
internal class DeletedAccountJournalRetryTest : DeleteAccountHarness() {
    private fun TestScope.reopen() {
        cleanup(session).start()
        runCurrent()
    }

    @Test
    fun `falla la primera escritura del diario y el libro - la cuenta queda apuntada y se retoma al reabrir`() =
        runTest {
            journal.failNextUpdates = 1
            flakyLedger.failWrites = true
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(listOf(PendingCleanup(A)), journal.entries)
            assertEquals(setOf(A, B), ledgerStore.ledger.attempts.keys)

            // El proceso muere: la limpieza nueva solo sabe lo que está en disco.
            flakyLedger.failWrites = false
            reopen()

            assertEquals(setOf(B), ledgerStore.ledger.attempts.keys)
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `con el diario fallando un rato, se vuelve a intentar solo sin esperar a que alguien entre`() =
        runTest {
            journal.fail = true
            flakyLedger.failWrites = true
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)
            assertEquals(emptyList<PendingCleanup>(), journal.entries)

            journal.fail = false
            advanceTimeBy(ONE_MINUTE_MILLIS)
            runCurrent()

            assertEquals(listOf(PendingCleanup(A)), journal.entries)
        }

    @Test
    fun `si falla la primera escritura del diario pero todo lo demas se solto, no queda nada apuntado`() =
        runTest {
            journal.failNextUpdates = 1
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(setOf(B), ledgerStore.ledger.attempts.keys)
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    private companion object {
        const val ONE_MINUTE_MILLIS = 60_000L
    }
}
