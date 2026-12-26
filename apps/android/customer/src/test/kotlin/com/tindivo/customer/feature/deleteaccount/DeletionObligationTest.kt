package com.tindivo.customer.feature.deleteaccount

import com.tindivo.core.network.ApiErrorCode
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * C3-R1-2: la obligación de limpiar una cuenta borrada queda en disco ANTES de pedir el borrado y no se pierde, ni al
 * morir el proceso ni al agotarse unos intentos; y nunca toca los datos de una cuenta que puede seguir viva.
 */
@OptIn(ExperimentalCoroutinesApi::class)
internal class DeletionObligationTest : DeleteAccountHarness() {
    private fun TestScope.reopen() {
        cleanup(session).start()
        runCurrent()
    }

    private fun assertCleaned() {
        assertEquals(setOf(B), ledgerStore.ledger.attempts.keys)
        assertEquals(setOf(B), courierStore.ledger.attempts.keys)
        assertEquals(emptyList<PendingCleanup>(), journal.entries)
        assertEquals(emptyMap<String, Boolean>(), intents.entries)
    }

    private fun assertUntouched() {
        assertEquals(setOf(A, B), ledgerStore.ledger.attempts.keys)
        assertEquals(setOf(A, B), courierStore.ledger.attempts.keys)
    }

    @Test
    fun `sin diario y con otra etapa rota, el proceso muere antes del primer reintento y al reabrir se limpia`() =
        runTest {
            journal.fail = true
            flakyLedger.failWrites = true
            val vm = viewModel()
            confirmAndDelete(vm)
            answer(deleted)
            assertEquals(DeletePhase.Deleted, vm.state.value.phase)
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
            assertEquals(mapOf(A to true), intents.entries)

            // El proceso muere aquí: no pasó ni un segundo, ningún reintento corrió. Solo queda lo del disco.
            journal.fail = false
            flakyLedger.failWrites = false
            reopen()

            assertCleaned()
        }

    @Test
    fun `el disco se recupera despues del quinto reintento, sin que entre nadie, y se limpia`() =
        runTest {
            journal.fail = true
            flakyLedger.failWrites = true
            val vm = viewModel()
            confirmAndDelete(vm)
            // Tampoco deja confirmar la nota: lo pendiente está solo en memoria.
            intents.fail = true
            answer(deleted)

            // 1 + 5 + 25 + 125 + 625 s son los cinco primeros; con dos horas pasaron todos y varios más.
            advanceTimeBy(TWO_HOURS_MILLIS)
            runCurrent()
            assertEquals(setOf(A, B), ledgerStore.ledger.attempts.keys)

            journal.fail = false
            flakyLedger.failWrites = false
            intents.fail = false
            advanceTimeBy(HALF_HOUR_MILLIS)
            runCurrent()

            assertCleaned()
        }

    @Test
    fun `lo pendiente se retoma al volver a primer plano sin esperar al siguiente reintento`() =
        runTest {
            flakyLedger.failWrites = true
            val limpieza = cleanup(session)
            val vm = viewModel(cleanup = limpieza)
            confirmAndDelete(vm)
            answer(deleted)
            advanceTimeBy(TWO_HOURS_MILLIS)

            flakyLedger.failWrites = false
            limpieza.onForeground()
            runCurrent()

            assertCleaned()
        }

    @Test
    fun `los registros ilegibles al arrancar se vuelven a leer sin que entre nadie`() =
        runTest {
            intents.entries[A] = true
            intents.fail = true
            journal.fail = true
            session.switchToSignedOut()
            reopen()
            assertUntouched()

            intents.fail = false
            journal.fail = false
            advanceTimeBy(HALF_HOUR_MILLIS)
            runCurrent()

            assertCleaned()
        }

    @Test
    fun `si el disco no deja anotar el borrado, no se pide, se dice y se puede reintentar`() =
        runTest {
            intents.fail = true
            val vm = viewModel()
            confirmAndDelete(vm)

            assertEquals(emptyList<String>(), calls)
            assertEquals(DeletePhase.Ready, vm.state.value.phase)
            assertEquals(DeleteNotice.NoSpace, vm.state.value.notice)
            assertUntouched()

            intents.fail = false
            confirmAndDelete(vm)
            assertEquals(listOf(A), calls)
            assertEquals("Anotado antes de la respuesta", mapOf(A to false), intents.entries)
            answer(deleted)
            assertCleaned()
        }

    @Test
    fun `el servidor dice que no la borro - la nota se quita y nada de la cuenta viva se toca`() =
        runTest {
            val vm = viewModel()
            confirmAndDelete(vm)
            answer(known(ApiErrorCode.Conflict, 409, MOTIVO))

            assertEquals(emptyMap<String, Boolean>(), intents.entries)
            reopen()
            advanceTimeBy(TWO_HOURS_MILLIS)
            assertUntouched()
        }

    @Test
    fun `se pierde la respuesta - queda la duda en disco y ni reabrir ni esperar tocan a quien puede vivir`() =
        runTest {
            for (respuesta in listOf(offline, unauthorized)) {
                session.switchTo(A)
                val vm = viewModel()
                confirmAndDelete(vm)
                answer(respuesta)
                assertEquals(mapOf(A to false), intents.entries)

                reopen()
                advanceTimeBy(TWO_HOURS_MILLIS)
                runCurrent()

                assertUntouched()
                assertEquals(mapOf(A to false), intents.entries)
            }
        }

    @Test
    fun `el proceso muere esperando la respuesta y la misma cuenta vuelve a entrar - vive, la duda se quita`() =
        runTest {
            confirmAndDelete(viewModel())
            assertEquals(mapOf(A to false), intents.entries)
            session.switchToSignedOut()
            reopen()

            session.switchTo(B)
            runCurrent()
            assertEquals("Que entre otra persona no prueba nada", mapOf(A to false), intents.entries)

            session.switchTo(A)
            runCurrent()
            assertEquals(emptyMap<String, Boolean>(), intents.entries)
            assertUntouched()
        }

    @Test
    fun `tras una respuesta perdida, un rechazo que no prueba nada deja la duda, y confirmar limpia`() =
        runTest {
            val vm = viewModel()
            confirmAndDelete(vm)
            answer(offline)

            confirmAndDelete(vm)
            answer(known(ApiErrorCode.ValidationError, 422, null))
            assertEquals(mapOf(A to false), intents.entries)

            confirmAndDelete(vm)
            answer(deleted)
            assertCleaned()
        }

    @Test
    fun `un 403 tras una respuesta perdida conserva la duda, y un 409 la quita`() =
        runTest {
            val vm = viewModel()
            confirmAndDelete(vm)
            answer(offline)
            confirmAndDelete(vm)
            answer(known(ApiErrorCode.Forbidden, 403, null))
            assertEquals(mapOf(A to false), intents.entries)

            confirmAndDelete(vm)
            answer(known(ApiErrorCode.Conflict, 409, MOTIVO))

            assertEquals(emptyMap<String, Boolean>(), intents.entries)
            assertUntouched()
        }

    @Test
    fun `la bolsa que no se pudo leer al borrar no se apunta - la nueva de un invitado sobrevive al reintento`() =
        runTest {
            val vm = viewModel()
            confirmAndDelete(vm)
            cartData.failReads = true
            cartData.failWrites = true
            answer(deleted)
            assertEquals(DeletePhase.Deleted, vm.state.value.phase)
            advanceTimeBy(TWO_HOURS_MILLIS)
            runCurrent()

            cartData.failReads = false
            cartData.failWrites = false
            fillCart()
            advanceTimeBy(HALF_HOUR_MILLIS)
            runCurrent()

            assertNotNull(cart())
            assertCleaned()
        }

    @Test
    fun `la pantalla se cierra con el borrado en vuelo y su 204 limpia igual`() =
        runTest {
            val owner = androidx.lifecycle.ViewModelStore()
            val vm = viewModel().also { owner.put("borrar", it) }
            confirmAndDelete(vm)
            owner.clear()

            answer(deleted)

            assertTrue(journal.entries.isEmpty())
            assertCleaned()
        }

    private companion object {
        const val HALF_HOUR_MILLIS = 1_801_000L
        const val TWO_HOURS_MILLIS = 7_200_000L
    }
}
