package com.tindivo.customer.push

import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

/**
 * El disco no deja guardar las preferencias de avisos (lleno o roto): la app sigue. En la app, una excepción sin capturar
 * en estas corrutinas la cierra; aquí hace fallar el `runTest`.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class NotificationsDiskFailureTest {
    private class BrokenPrefsStore(
        private val memory: MemoryPrefsStore,
    ) : NotificationPrefsStore {
        var broken = true
        override val prefs: Flow<NotificationPrefs> = memory.prefs

        override suspend fun update(transform: (NotificationPrefs) -> NotificationPrefs) {
            // Como DataStore: lo que no cambia nada no se escribe, y no falla.
            if (broken && transform(memory.flow.value) != memory.flow.value) throw IOException("disco lleno")
            memory.update(transform)
        }
    }

    private class BrokenSwitch : PushSwitch {
        val calls = mutableListOf<String>()

        override fun refresh() = Unit

        override suspend fun optIn() {
            calls += "optIn"
            throw IOException("disco lleno")
        }

        override suspend fun optOut() {
            calls += "optOut"
            throw IOException("disco lleno")
        }
    }

    private val memory = MemoryPrefsStore()
    private val prefs = BrokenPrefsStore(memory)
    private val push = BrokenSwitch()

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel(granted: Boolean = false) =
        NotificationsViewModel(prefs, FakeNotificationAccess(granted = granted), push, SDK)

    @Test
    fun `Ahora no sin poder guardar no tumba la app y la hoja no vuelve en esta pantalla`() =
        runTest {
            val vm = viewModel()
            vm.onOrderStatus("validando")
            assertTrue(vm.state.value.sheetVisible)

            vm.decline()
            vm.onOrderStatus("preparing")

            assertFalse(vm.state.value.sheetVisible)
        }

    @Test
    fun `Si, activar sin poder guardar pide el permiso igual`() =
        runTest {
            val vm = viewModel()
            vm.onOrderStatus("validando")

            vm.accept()

            assertEquals(NotificationsEvent.RequestPermission, vm.event.first())
        }

    @Test
    fun `el interruptor sin poder guardar no tumba la app, ni al apagar ni al encender`() =
        runTest {
            viewModel(granted = true).toggle()
            memory.flow.value = NotificationPrefs(enabled = false)
            viewModel(granted = true).toggle()

            assertEquals(listOf("optOut", "optIn"), push.calls)
        }

    @Test
    fun `con los avisos ya encendidos, no poder guardar que paso el momento no tumba la app`() =
        runTest {
            val vm = viewModel(granted = true)

            vm.onOrderStatus("validando")

            assertFalse(vm.state.value.sheetVisible)
        }

    @Test
    fun `volver a primer plano con una baja pendiente y el disco roto no tumba la app, y luego se reintenta`() =
        runTest {
            memory.flow.value = NotificationPrefs(enabled = true, unregisterPending = true)
            val session = FakeSessionStore(SessionState.SignedIn("A", "e0"))
            val rig = PresenterRig(session)
            val registrar =
                PushRegistrar(
                    sessionStore = session,
                    installations = rig.installations,
                    tokens = FakePushTokens(),
                    access = FakeNotificationAccess(granted = true),
                    devices = FakePushDevices(),
                    description = TestDevice,
                    presenter = rig.presenter,
                    scope = CoroutineScope(backgroundScope.coroutineContext + UnconfinedTestDispatcher(testScheduler)),
                    prefs = prefs,
                )

            registrar.refresh()
            assertTrue(memory.flow.value.unregisterPending)

            prefs.broken = false
            registrar.refresh()
            assertFalse(memory.flow.value.unregisterPending)
        }

    private companion object {
        const val SDK = 34
    }
}
