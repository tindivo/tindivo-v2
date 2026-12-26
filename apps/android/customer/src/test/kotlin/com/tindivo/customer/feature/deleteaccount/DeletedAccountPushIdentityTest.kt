package com.tindivo.customer.feature.deleteaccount

import com.tindivo.customer.feature.AccountScopedData
import com.tindivo.customer.push.DataStorePushInstallationStore
import com.tindivo.customer.push.FakeNotificationAccess
import com.tindivo.customer.push.FakePushDevices
import com.tindivo.customer.push.FakePushTokens
import com.tindivo.customer.push.MemoryDataStore
import com.tindivo.customer.push.PresenterRig
import com.tindivo.customer.push.PushInstallationSnapshot
import com.tindivo.customer.push.PushRegistrar
import com.tindivo.customer.push.TestDevice
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** C3-R1-2 (B2): el identificador de una cuenta borrada tampoco queda en `tindivo_push_installation.json`. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class DeletedAccountPushIdentityTest : DeleteAccountHarness() {
    private val identity = MemoryDataStore(PushInstallationSnapshot())
    private val tokens = FakePushTokens()
    private val devices = FakePushDevices()

    /** Los avisos de verdad, con la cuenta A ya entrada; los que siguen la sesión, si [follows]. */
    private fun TestScope.registrar(
        follows: Boolean = true,
        dispatcher: TestDispatcher = UnconfinedTestDispatcher(testScheduler),
    ): PushRegistrar {
        session.switchTo(A, "e0")
        val rig = PresenterRig(session, DataStorePushInstallationStore(identity))
        val registrar =
            PushRegistrar(
                sessionStore = session,
                installations = rig.installations,
                tokens = tokens,
                access = FakeNotificationAccess(granted = true),
                devices = devices,
                description = TestDevice,
                presenter = rig.presenter,
                scope = CoroutineScope(backgroundScope.coroutineContext + dispatcher),
            )
        moreAccountData += AccountScopedData(registrar::forgetAccount)
        if (follows) registrar.start()
        runCurrent()
        return registrar
    }

    private fun assertForgotten() {
        assertFalse(
            "${identity.data.value}",
            identity.data.value
                .toString()
                .contains(A),
        )
    }

    @Test
    fun `el UUID de la cuenta borrada no queda en la identidad de avisos y el token se borra`() =
        runTest {
            registrar()
            assertEquals(
                A,
                identity.data.value.installation
                    ?.accountId,
            )
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)
            runCurrent()

            assertEquals(DeletePhase.Deleted, vm.state.value.phase)
            assertForgotten()
            assertEquals(1, tokens.deletes)
            assertEquals(emptyList<Any>(), identity.data.value.pending)
            assertEquals(emptyMap<String, Boolean>(), intents.entries)
        }

    @Test
    fun `si el token no se pudo borrar queda pendiente sin nombrar a la cuenta`() =
        runTest {
            registrar()
            tokens.deleteWorks = false
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)
            advanceTimeBy(HOUR_MILLIS)
            runCurrent()

            assertForgotten()
            assertEquals(
                listOf(false),
                identity.data.value.pending
                    .map { it.tokenDone },
            )
        }

    @Test
    fun `la limpieza llega antes que el cierre de los avisos - el cierre no la vuelve a nombrar y borra el token`() =
        runTest {
            registrar(follows = false).beforeSignOut("nadie")
            val store = DataStorePushInstallationStore(identity)
            store.bindTo(A, "e0")
            val vm = viewModel()
            confirmAndDelete(vm)
            answer(deleted)
            assertEquals(SessionState.SignedOut, session.state.value)
            assertForgotten()
            assertEquals(0, tokens.deletes)

            // Los avisos ven el cierre después: arrancan a seguir la sesión con todo ya soltado.
            assertNull(store.beginSignOut(A))
            val late = PresenterRig(session, store)
            PushRegistrar(
                session,
                store,
                tokens,
                FakeNotificationAccess(granted = true),
                devices,
                TestDevice,
                late.presenter,
                CoroutineScope(backgroundScope.coroutineContext + UnconfinedTestDispatcher(testScheduler)),
            ).start()
            runCurrent()

            assertForgotten()
            assertEquals(1, tokens.deletes)
            assertEquals(emptyList<Any>(), identity.data.value.pending)
        }

    @Test
    fun `con los avisos ya arrancados, si la limpieza llega antes que su cierre, el cierre borra el token`() =
        runTest {
            // En pausa: ve el cierre de la sesión solo cuando la prueba lo deja correr.
            val registrar = registrar(dispatcher = StandardTestDispatcher(testScheduler))
            val installation = identity.data.value.installation
            assertEquals(A, installation?.accountId)
            assertEquals(0, tokens.deletes)

            session.switchToSignedOut()
            registrar.forgetAccount(A)
            assertForgotten()
            assertEquals(0, tokens.deletes)
            runCurrent()

            assertEquals(1, tokens.deletes)
            assertEquals(emptyList<Any>(), identity.data.value.pending)
        }

    @Test
    fun `con un registro de la cuenta en vuelo se espera, y no vuelve a quedar atada`() =
        runTest {
            val hold = CompletableDeferred<Unit>()
            devices.holdRegister = hold
            registrar()
            val vm = viewModel()

            confirmAndDelete(vm)
            answer(deleted)
            advanceTimeBy(HOUR_MILLIS)
            devices.holdRegister = null
            hold.complete(Unit)
            advanceTimeBy(HOUR_MILLIS)
            runCurrent()

            assertForgotten()
            assertEquals(emptyMap<String, Boolean>(), intents.entries)
        }

    private companion object {
        const val HOUR_MILLIS = 3_600_000L
    }
}
