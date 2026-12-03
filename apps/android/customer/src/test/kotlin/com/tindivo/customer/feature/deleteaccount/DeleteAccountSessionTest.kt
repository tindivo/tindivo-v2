package com.tindivo.customer.feature.deleteaccount

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Cambios de cuenta alrededor del borrado: jamás se borra ni se limpia nada de otra cuenta por lo que confirmó A. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class DeleteAccountSessionTest : DeleteAccountHarness() {
    @Test
    fun `si la sesion cambia de cuenta antes de confirmar, no sale nada y la pantalla se cierra`() =
        runTest {
            val vm = viewModel()

            session.switchTo(B)
            runCurrent()
            confirmAndDelete(vm)

            assertTrue(calls.isEmpty())
            assertEquals(DeletePhase.Left, vm.state.value.phase)
        }

    @Test
    fun `si la sesion se cierra antes de confirmar, no sale nada`() =
        runTest {
            val vm = viewModel()

            session.switchToSignedOut()
            runCurrent()
            confirmAndDelete(vm)

            assertTrue(calls.isEmpty())
            assertEquals(DeletePhase.Left, vm.state.value.phase)
        }

    @Test
    fun `un cambio de cuenta sin que el colector lo vea igual impide el envio`() =
        runTest {
            val vm = viewModel()
            vm.onTyped(CONFIRM_WORD)

            // Sin runCurrent: el colector aún no procesó a B, pero la sesión vigente ya es B.
            session.switchTo(B)
            vm.delete()
            runCurrent()

            assertTrue(calls.isEmpty())
            assertEquals(DeletePhase.Left, vm.state.value.phase)
        }

    @Test
    fun `204 de A con B ya dentro no toca la sesion ni la bolsa de B y no dice borrada`() =
        runTest {
            fillCart()
            duringRequest = { session.switchTo(B) }
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(listOf(A), calls)
            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertEquals(SessionState.SignedIn(B), session.state.value)
            assertNotNull(cart())
            // Lo único que se suelta es lo que era solo de A.
            assertEquals(setOf(B), ledgerStore.ledger.attempts.keys)
            assertEquals(B_KEY, ledgerStore.ledger.attempts[B]?.key)
            assertEquals(setOf(B), ledgerStore.ledger.acknowledged)
        }

    @Test
    fun `401 de A con B ya dentro tampoco toca nada de B`() =
        runTest {
            fillCart()
            duringRequest = { session.switchTo(B) }
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(unauthorized)

            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertNull(vm.state.value.notice)
            assertEquals(SessionState.SignedIn(B), session.state.value)
            assertEquals(0, session.signOutCalls)
            assertNotNull(cart())
            assertEquals(setOf(A, B), ledgerStore.ledger.attempts.keys)
        }

    @Test
    fun `si B entra justo cuando se suelta lo local, su sesion y su bolsa se quedan`() =
        runTest {
            fillCart()
            val vm = viewModel()
            // Entra B entre el 204 y el cierre de la sesión de A.
            session.beforeSignOutLocally = { session.switchTo(B) }

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertEquals(SessionState.SignedIn(B), session.state.value)
            assertNotNull(cart())
        }

    @Test
    fun `de A a B y de vuelta a A durante la peticion cierra la sesion de A pero no vacia la bolsa`() =
        runTest {
            fillCart()
            duringRequest = { session.switchTo(B) }
            val vm = viewModel()

            confirmAndDelete(vm)
            session.switchTo(A)
            runCurrent()
            answer(deleted)

            // La sesión de A ya no vale: se cierra. La bolsa pudo ser de B entretanto: se deja.
            assertEquals(SessionState.SignedOut, session.state.value)
            assertNotNull(cart())
            assertEquals(DeletePhase.Left, vm.state.value.phase)
        }

    @Test
    fun `A, B y otra vez A sin que el colector vea a B - 204 no vacia la bolsa ni toca lo de B y no dice borrada`() =
        runTest {
            fillCart()
            // Las dos entradas seguidas, sin suspender entre ellas: el colector (un StateFlow) solo puede ver A.
            duringRequest = {
                session.switchTo(B)
                session.switchTo(A)
            }
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertNotNull(cart())
            assertEquals(setOf(B), ledgerStore.ledger.attempts.keys)
            assertEquals(B_KEY, ledgerStore.ledger.attempts[B]?.key)
            assertEquals(setOf(B), ledgerStore.ledger.acknowledged)
        }

    @Test
    fun `B entra y cierra sin que el colector vea a B - 204 no vacia la bolsa y no dice borrada`() =
        runTest {
            fillCart()
            duringRequest = {
                session.switchTo(B)
                session.switchToSignedOut()
            }
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertEquals(SessionState.SignedOut, session.state.value)
            assertNotNull(cart())
            assertEquals(setOf(B), ledgerStore.ledger.attempts.keys)
        }

    @Test
    fun `B entra y cierra justo antes de soltar la sesion de A - la bolsa se queda`() =
        runTest {
            fillCart()
            val vm = viewModel()
            session.beforeSignOutLocally = {
                session.switchTo(B)
                session.switchToSignedOut()
            }

            confirmAndDelete(vm)
            answer(deleted)

            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertNotNull(cart())
        }

    @Test
    fun `A, B y otra vez A antes de confirmar sin que el colector lo vea - no sale nada`() =
        runTest {
            val vm = viewModel()
            vm.onTyped(CONFIRM_WORD)

            session.switchTo(B)
            session.switchTo(A)
            vm.delete()
            runCurrent()

            assertTrue(calls.isEmpty())
            assertEquals(DeletePhase.Left, vm.state.value.phase)
        }

    @Test
    fun `un 409 que vuelve con B dentro no muestra el motivo de A a B`() =
        runTest {
            duringRequest = { session.switchTo(B) }
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(known(ApiErrorCode.Conflict, 409, MOTIVO))

            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertNull(vm.state.value.notice)
            assertEquals(SessionState.SignedIn(B), session.state.value)
        }

    @Test
    fun `tras un 401, si entra B, la pantalla se cierra sin el aviso de no pudimos confirmar`() =
        runTest {
            fillCart()
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(unauthorized)
            assertEquals(DeletePhase.Unconfirmed, vm.state.value.phase)
            assertEquals(DeleteNotice.Unconfirmed, vm.state.value.notice)
            val bag = checkNotNull(cart())

            session.switchTo(B)
            runCurrent()

            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertNull(vm.state.value.notice)
            // Lo de B intacto: su sesión, su intento de pedido y la bolsa.
            assertEquals(SessionState.SignedIn(B), session.state.value)
            assertEquals(1, session.signOutCalls)
            assertTrue(session.signOutLocallyCalls.isEmpty())
            assertEquals(bag, cart())
            assertEquals(setOf(A, B), ledgerStore.ledger.attempts.keys)
            assertEquals(B_KEY, ledgerStore.ledger.attempts[B]?.key)
        }

    @Test
    fun `tras un 401, B entra y vuelve A sin que el colector vea a B - la pantalla se cierra sin aviso`() =
        runTest {
            fillCart()
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(unauthorized)
            assertEquals(DeletePhase.Unconfirmed, vm.state.value.phase)
            assertEquals(DeleteNotice.Unconfirmed, vm.state.value.notice)
            val bag = checkNotNull(cart())

            // Las dos entradas seguidas, sin suspender entre ellas: el colector de la sesión solo puede ver A.
            session.switchTo(B)
            session.switchTo(A)
            runCurrent()

            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertNull(vm.state.value.notice)
            assertEquals(SessionState.SignedIn(A), session.state.value)
            assertEquals(1, session.signOutCalls)
            assertTrue(session.signOutLocallyCalls.isEmpty())
            assertEquals(bag, cart())
            assertEquals(setOf(A, B), ledgerStore.ledger.attempts.keys)
            assertEquals(B_KEY, ledgerStore.ledger.attempts[B]?.key)
        }

    // Con el fake, `switchTo` sube `signInGeneration` junto con el estado: aqui la comprobacion de generacion y
    // `otherAccountSeen` ya frenan la respuesta y esta prueba no pone en rojo la guarda de userId (`isSignedInAs`). Esa guarda
    // NO es redundante con el almacen real: ver la prueba de la ventana entre el estado y la generacion, mas abajo.
    @Test
    fun `la cuenta cambia a mitad de la peticion, el resultado tardio se descarta`() =
        runTest {
            fillCart()
            duringRequest = { session.switchTo(B) }
            val vm = viewModel()
            val seen = mutableListOf<DeleteAccountUiState>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.state.collect { seen += it } }

            confirmAndDelete(vm)
            answer(known(ApiErrorCode.Conflict, 409, MOTIVO))

            assertTrue(seen.toString(), seen.none { it.notice != null })
            assertEquals(DeletePhase.Left, vm.state.value.phase)
            assertEquals(SessionState.SignedIn(B), session.state.value)
            assertEquals(emptyList<String>(), session.signOutIfCalls)
            assertNotNull(cart())
        }

    /**
     * El almacen real publica `SignedIn(B)` (adopt) y solo despues sube `signInGeneration`. En esa ventana la generacion
     * leida es la confirmada y el colector aun no marco `otherAccountSeen` (corre en Main, la entrada viene de otro hilo):
     * la unica barrera es la guarda de cuenta (`isSignedInAs`). Este almacen de prueba la reproduce: estado propio en B,
     * generacion del fake sin subir.
     */
    private class WindowStore(
        fake: FakeSessionStore,
        initial: SessionState,
    ) : SessionStore by fake {
        val own = MutableStateFlow(initial)
        override val state: StateFlow<SessionState> = own.asStateFlow()
    }

    @Test
    fun `con el estado ya en B y la generacion sin subir, la respuesta tardia de A se descarta`() =
        runTest {
            val window = WindowStore(session, SessionState.SignedIn(A))
            val gate = CompletableDeferred<ApiResult<Unit>>()
            val vm = viewModel(deleter = { gate.await() }, store = window)
            val seen = mutableListOf<DeleteAccountUiState>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.state.collect { seen += it } }
            confirmAndDelete(vm)

            gate.complete(known(ApiErrorCode.Conflict, 409, MOTIVO))
            window.own.value = SessionState.SignedIn(B)
            runCurrent()

            assertTrue(seen.toString(), seen.none { it.notice != null })
            assertEquals(DeletePhase.Left, vm.state.value.phase)
        }

    @Test
    fun `con el estado ya en B y la generacion sin subir, un 401 tardio de A no cierra la sesion de B`() =
        runTest {
            val window = WindowStore(session, SessionState.SignedIn(A))
            val gate = CompletableDeferred<ApiResult<Unit>>()
            val vm = viewModel(deleter = { gate.await() }, store = window)
            confirmAndDelete(vm)

            gate.complete(unauthorized)
            window.own.value = SessionState.SignedIn(B)
            runCurrent()

            assertEquals(emptyList<String>(), session.signOutIfCalls)
            assertEquals(DeletePhase.Left, vm.state.value.phase)
        }
}
