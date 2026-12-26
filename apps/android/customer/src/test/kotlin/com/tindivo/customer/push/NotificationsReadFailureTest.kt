package com.tindivo.customer.push

import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.support.FaultyDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * C3-R2-2: leer las preferencias lanza `IOException`, al empezar o después de haber leído. En la app, una excepción sin
 * capturar en estas corrutinas la cierra; aquí hace fallar el `runTest`.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class NotificationsReadFailureTest {
    private val saved = NotificationPrefs(offered = true, enabled = false)
    private val disk = FaultyDataStore(NotificationPrefsSnapshot(prefs = saved))
    private val push = FakePushSwitch(MemoryPrefsStore())

    /** Lo mínimo sobre el disco: la lectura llega al ViewModel tal como la da DataStore. */
    private val prefs =
        object : NotificationPrefsStore {
            override val prefs: Flow<NotificationPrefs> = disk.data.map { it.prefs }

            override suspend fun update(transform: (NotificationPrefs) -> NotificationPrefs) {
                disk.updateData { it.copy(prefs = transform(it.prefs)) }
            }

            override fun remember(change: (NotificationPrefs) -> NotificationPrefs) = error("Nadie respondió nada")
        }

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel() = NotificationsViewModel(prefs, FakeNotificationAccess(granted = true), push, SDK)

    private fun TestScope.assertRecovers(vm: NotificationsViewModel) {
        disk.failReads = false
        advanceTimeBy(ONE_MINUTE_MILLIS)
        runCurrent()
        val status = assertNotNullStatus(vm)
        assertFalse("Lo guardado era «apagado»", status.on)
        assertEquals(
            BannerExit.OpenAccount,
            vm.state.value.status
                ?.banner,
        )
    }

    private fun assertNotNullStatus(vm: NotificationsViewModel): NotificationStatus {
        assertNotNull(vm.state.value.status)
        return checkNotNull(vm.state.value.status)
    }

    @Test
    fun `si la primera lectura falla no se sabe, nada se enciende ni se escribe, y al volver el disco se recupera`() =
        runTest {
            disk.failReads = true
            val vm = viewModel()
            assertNull(vm.state.value.status)

            vm.onOrderStatus("validando")
            vm.toggle()
            advanceTimeBy(TEN_MINUTES_MILLIS)
            runCurrent()

            assertNull(vm.state.value.status)
            assertNull(
                vm.state.value.status
                    ?.banner,
            )
            assertFalse(vm.state.value.sheetVisible)
            assertEquals(emptyList<String>(), push.calls)
            assertEquals(saved, disk.disk.value.prefs)
            assertEquals(0, disk.writes)
            assertRecovers(vm)
        }

    @Test
    fun `si la lectura falla despues de haber leido pasa a no se sabe, y al volver el disco se recupera`() =
        runTest {
            val vm = viewModel()
            assertFalse(assertNotNullStatus(vm).on)

            disk.failReads = true
            runCurrent()

            assertNull(vm.state.value.status)
            assertEquals(saved, disk.disk.value.prefs)
            assertRecovers(vm)
            // Y otra vez: recuperarse no gasta los intentos.
            disk.failReads = true
            runCurrent()
            assertNull(vm.state.value.status)
            assertRecovers(vm)
        }

    // --- El mismo fallo en el registro de avisos (PushRegistrar) ---

    private val identity = FaultyDataStore(PushInstallationSnapshot())
    private val session = FakeSessionStore(SessionState.SignedIn("A", "e0"))
    private val rig = PresenterRig(session, DataStorePushInstallationStore(identity))
    private val devices = FakePushDevices()

    private fun boundAccount(): String? {
        val installation = identity.disk.value.installation
        return installation?.accountId
    }

    private fun TestScope.registrar() =
        PushRegistrar(
            sessionStore = session,
            installations = rig.installations,
            tokens = FakePushTokens(),
            access = FakeNotificationAccess(granted = true),
            devices = devices,
            description = TestDevice,
            presenter = rig.presenter,
            scope = CoroutineScope(backgroundScope.coroutineContext + UnconfinedTestDispatcher(testScheduler)),
        )

    @Test
    fun `al arrancar con la identidad ilegible el registro no tumba la app y se hace al volver a primer plano`() =
        runTest {
            identity.failReads = true
            val registrar = registrar()

            registrar.start()
            runCurrent()
            registrar.refresh()
            assertEquals(emptyList<PushCall>(), devices.calls)

            identity.failReads = false
            registrar.refresh()
            runCurrent()

            assertEquals(listOf("PUT" to "A"), devices.calls.map { it.method to it.accountId })
        }

    @Test
    fun `cerrada la sesion con la identidad ilegible no se pinta nada, y la identidad se suelta al poder leer`() =
        runTest {
            val registrar = registrar()
            registrar.start()
            runCurrent()
            assertEquals("A", boundAccount())
            val clears = rig.notifications.clears

            identity.failReads = true
            session.switchToSignedOut()
            runCurrent()
            assertTrue(rig.notifications.clears > clears)
            assertEquals("A", boundAccount())

            identity.failReads = false
            registrar.refresh()
            runCurrent()
            assertNull(boundAccount())

            // El colector de la sesión sigue vivo: otra entrada se registra.
            session.switchTo("B", "e1")
            runCurrent()
            assertEquals("B", boundAccount())
        }

    private companion object {
        const val SDK = 34
        const val ONE_MINUTE_MILLIS = 60_000L
        const val TEN_MINUTES_MILLIS = 600_000L
    }
}
