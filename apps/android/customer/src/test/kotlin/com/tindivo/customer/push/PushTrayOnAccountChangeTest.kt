package com.tindivo.customer.push

import com.tindivo.customer.session.FakeBackend
import com.tindivo.customer.session.SessionPublishLock
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SignInResult
import com.tindivo.customer.session.SupabaseSessionStore
import com.tindivo.customer.session.TEST_NOW
import com.tindivo.customer.session.TokenSnapshot
import com.tindivo.customer.session.testClock
import com.tindivo.customer.session.testJwtWithEntry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * C3-E-R1-01: un aviso de A que ya está en la bandeja se retira en el MISMO paso en que la sesión deja de ser la suya,
 * aunque el observador del registrador esté esperando la red o el disco. Con el almacén de sesión real y el candado que
 * comparte con la puerta de los avisos.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PushTrayOnAccountChangeTest {
    private val backend =
        FakeBackend().apply {
            stored = TokenSnapshot(testJwtWithEntry("e0"), "user-a", TEST_NOW + 3600)
            signInResult = { TokenSnapshot(testJwtWithEntry("e1"), "user-b", TEST_NOW + 3600) }
        }
    private val publishLock = SessionPublishLock()
    private val notifications = FakePushNotifications()
    private val devices = FakePushDevices()
    private val installations =
        GatedInstallations(DataStorePushInstallationStore(MemoryDataStore(PushInstallationSnapshot())))

    /** Lo que había en la bandeja en el instante en que alguien pudo ver cada sesión nueva. */
    private val trayWhenVisible = mutableListOf<Pair<SessionState, Set<String>>>()

    private fun TestScope.start(): Pair<SupabaseSessionStore, PushPresenter> {
        val scope = CoroutineScope(backgroundScope.coroutineContext + UnconfinedTestDispatcher(testScheduler))
        val store = SupabaseSessionStore(backend, testClock, scope, Dispatchers.Unconfined, publishLock)
        val presenter = PushPresenter(store, installations, notifications, publishLock)
        // Antes que el registrador: ve cada sesión sin que él haya podido limpiar nada.
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            store.state.collect { trayWhenVisible += it to notifications.visible.keys.toSet() }
        }
        PushRegistrar(
            sessionStore = store,
            installations = installations,
            tokens = FakePushTokens(),
            access = FakeNotificationAccess(granted = true),
            devices = devices,
            description = TestDevice,
            presenter = presenter,
            scope = scope,
        ).start()
        runCurrent()
        return store to presenter
    }

    private fun notice(install: String) =
        NativePushPayload(
            type = "OrderStatusChanged",
            tag = "pedido-de-a",
            title = "Pedro va por tu pedido",
            body = "Lo recoge en Pollería Sabor",
            deepLink = "/pedido/AB2C3D4E",
            install = install,
        )

    private suspend fun PushPresenter.showOneOfA() {
        assertTrue(onPush(notice(checkNotNull(installations.current()).installId)))
        assertEquals(setOf("pedido-de-a"), notifications.visible.keys)
    }

    private fun assertRemoved(next: SessionState) {
        assertEquals(next, trayWhenVisible.last().first)
        assertEquals("la bandeja al hacerse visible $next", emptySet<String>(), trayWhenVisible.last().second)
        assertTrue(notifications.visible.isEmpty())
    }

    @Test
    fun `con el registro de A esperando la red, un cierre automatico deja la bandeja limpia`() =
        runTest {
            devices.holdRegister = CompletableDeferred()
            val (store, presenter) = start()
            assertEquals("el registro de A está en vuelo", 1, devices.calls.size)
            presenter.showOneOfA()

            store.signOutLocally("user-a")

            assertRemoved(SessionState.SignedOut)
        }

    @Test
    fun `con el registro de A esperando la red, entrar con B deja la bandeja limpia`() =
        runTest {
            devices.holdRegister = CompletableDeferred()
            val (store, presenter) = start()
            presenter.showOneOfA()

            assertEquals(SignInResult.Success, store.signInWithGoogle("id", "nonce", termsPending = false))

            assertRemoved(SessionState.SignedIn("user-b", "e1"))
        }

    @Test
    fun `con el disco de la instalacion sin responder, un cierre automatico deja la bandeja limpia`() =
        runTest {
            val (store, presenter) = start()
            presenter.showOneOfA()
            installations.gate = CompletableDeferred()

            store.signOutLocally("user-a")

            assertRemoved(SessionState.SignedOut)
        }

    @Test
    fun `una sesion que ya no vale al abrir la app no deja avisos, con el disco sin responder`() =
        runTest {
            backend.stored = null
            notifications.visible["pedido-de-a"] = notice("otra")
            installations.gate = CompletableDeferred()

            start()

            assertRemoved(SessionState.SignedOut)
        }

    @Test
    fun `refrescar la sesion de A no toca sus avisos`() =
        runTest {
            backend.refreshResult = { TokenSnapshot(testJwtWithEntry("e0"), "user-a", TEST_NOW + 7200) }
            val (store, presenter) = start()
            presenter.showOneOfA()

            store.refresh()

            assertEquals(setOf("pedido-de-a"), notifications.visible.keys)
        }

    @Test
    fun `si la bandeja falla al vaciarse, la sesion se cierra igual`() =
        runTest {
            val (store, _) = start()
            publishLock.whenAccountLeaves { error("bandeja") }

            store.signOutLocally("user-a")

            assertEquals(SessionState.SignedOut, store.state.value)
        }
}
