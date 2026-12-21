package com.tindivo.customer.feature.deleteaccount

import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.customer.feature.checkout.Ledger
import com.tindivo.customer.feature.checkout.LedgerStore
import com.tindivo.customer.feature.courier.CourierAttempts
import com.tindivo.customer.feature.courier.CourierSendResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/**
 * C1-005: al borrar la cuenta A se va también su intento de Entregas (`tindivo_courier_ledger.json`): solo el de A, B
 * intacto. Un fallo de disco deja A pendiente y se retoma al reabrir; un envío de A en vuelo termina antes de que se
 * olvide su clave, y nada de A queda al final.
 */
@OptIn(ExperimentalCoroutinesApi::class)
internal class DeletedAccountCourierLedgerTest : DeleteAccountHarness() {
    private fun TestScope.reopen() {
        cleanup().start()
        runCurrent()
    }

    private fun assertOnlyB() {
        assertEquals(setOf(B), courierStore.ledger.attempts.keys)
        assertEquals(
            B_COURIER_KEY,
            courierStore.ledger.attempts
                .getValue(B)
                .key,
        )
        assertEquals(setOf(B), courierStore.ledger.acknowledged)
    }

    @Test
    fun `C1-005 borrar A quita su intento de Entregas y deja el de B`() =
        runTest {
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(DeletePhase.Deleted, vm.state.value.phase)
            assertOnlyB()
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `C1-005 con el disco de Entregas roto A queda pendiente y al reabrir se suelta`() =
        runTest {
            flakyCourier.failWrites = true
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(DeletePhase.Deleted, vm.state.value.phase)
            assertEquals(setOf(A, B), courierStore.ledger.attempts.keys)
            assertEquals(listOf(PendingCleanup(A, cart = null)), journal.entries)

            flakyCourier.failWrites = false
            reopen()

            assertOnlyB()
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `C1-005 un envio de A en vuelo termina y despues se olvida su clave`() =
        runTest {
            // El intento guardado de A es de hace 1 ms: su clave sigue vigente y el envío sale con ella.
            val courier = CourierAttempts(flakyCourier, clock = { 2L })
            val response = CompletableDeferred<ApiResult<Unit>>()
            val sending =
                backgroundScope.async { courier.send(A) { response.await() } }
            runCurrent()
            val vm = viewModel(cleanup = cleanup(courier = courier))

            confirmAndDelete(vm)
            answer(deleted)
            // Corte de red: sin el borrado, la clave de A quedaría incierta para su reintento.
            response.complete(ApiResult.Failure(AppError.Network(IOException("sin red"))))
            runCurrent()

            assertTrue(sending.await() is CourierSendResult.Failed)
            assertEquals(DeletePhase.Deleted, vm.state.value.phase)
            assertOnlyB()
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    @Test
    fun `un envio que arranca al cerrar la sesion termina antes de que se olvide su clave`() =
        runTest {
            // Un envío de A que arranca justo cuando se cierra la sesión (la última vez que la pantalla aún lo dejaba):
            // toma el candado de A y se queda leyendo el registro, ANTES de escribir su clave. La limpieza tiene que
            // olvidar la cuenta después de eso, no antes: si no, la clave que escribe al seguir se quedaría.
            val gated = GatedLedgerStore(flakyCourier)
            val courier = CourierAttempts(gated, clock = { 2L })
            var sending: Deferred<CourierSendResult<Unit>>? = null
            session.beforeSignOutLocally = {
                if (sending == null) {
                    gated.armed = true
                    sending =
                        backgroundScope.async(start = CoroutineStart.UNDISPATCHED) {
                            courier.send(A) { ApiResult.Failure(AppError.Network(IOException("sin red"))) }
                        }
                }
            }
            val vm = viewModel(cleanup = cleanup(courier = courier))

            confirmAndDelete(vm)
            answer(deleted)
            gated.release()
            runCurrent()

            assertTrue(requireNotNull(sending).await() is CourierSendResult.Failed)
            assertEquals(DeletePhase.Deleted, vm.state.value.phase)
            assertOnlyB()
            assertEquals(emptyList<PendingCleanup>(), journal.entries)
        }

    /** Un registro cuya lectura, mientras [armed], espera a [release]: el envío queda entre el candado y la escritura. */
    private class GatedLedgerStore(
        private val delegate: LedgerStore,
    ) : LedgerStore {
        var armed = false
        private val gate = CompletableDeferred<Unit>()

        fun release() {
            gate.complete(Unit)
        }

        override suspend fun read(): Ledger {
            if (armed) gate.await()
            return delegate.read()
        }

        override suspend fun write(ledger: Ledger) = delegate.write(ledger)
    }
}
