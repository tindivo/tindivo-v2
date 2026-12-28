package com.tindivo.customer.push

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * C1-006: la hoja de avisos se retira cuando el pedido deja de estar vivo (cancelado, entregado o un estado que esta
 * versión no conoce), y una decisión pendiente de mostrarla se invalida aunque la lectura de preferencias termine
 * después. Nunca se pide el permiso por su cuenta.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class NotificationsSheetRetireTest {
    /** Preferencias cuya lectura se queda esperando hasta [release]. */
    private class HeldPrefsStore : NotificationPrefsStore {
        val flow = MutableStateFlow(NotificationPrefs())
        private val gate = CompletableDeferred<Unit>()

        override val prefs: Flow<NotificationPrefs> =
            flow {
                gate.await()
                emitAll(flow)
            }

        fun release() {
            gate.complete(Unit)
        }

        override suspend fun update(transform: (NotificationPrefs) -> NotificationPrefs) {
            flow.value = transform(flow.value)
        }

        override fun remember(change: (NotificationPrefs) -> NotificationPrefs) {
            flow.value = change(flow.value)
        }
    }

    private val prefs = MemoryPrefsStore()
    private val access = FakeNotificationAccess(granted = false)
    private val push = FakePushSwitch(prefs)

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private val notLive = listOf("cancelled", "delivered", "algo_nuevo", "")

    @Test
    fun `C1-006 con la hoja abierta, un pedido que deja de estar vivo la retira y ya cuenta como ofrecida`() {
        notLive.forEach { next ->
            prefs.flow.value = NotificationPrefs()
            val vm = NotificationsViewModel(prefs, access, push, SDK)
            vm.onOrderStatus("validando")
            assertTrue(next, vm.state.value.sheetVisible)

            vm.onOrderStatus(next)

            assertFalse(next, vm.state.value.sheetVisible)
            // Retirarla no es responder: ni permiso, ni registro, ni «Ahora no» guardado. Pero ya se vio (CUS-NOT-001).
            assertEquals(next, emptyList<String>(), push.calls)
            assertEquals(next, NotificationPrefs(offered = true), prefs.flow.value)

            // Otro pedido, en esta pantalla o en otra: no se vuelve a ofrecer (CA-NOT-01).
            vm.onOrderStatus("validando")
            assertFalse(next, vm.state.value.sheetVisible)
            val other = NotificationsViewModel(prefs, access, push, SDK)
            other.onOrderStatus("confirmed")
            assertFalse(next, other.state.value.sheetVisible)
        }
    }

    @Test
    fun `C1-006 una lectura de preferencias que termina despues del cambio no muestra la hoja`() {
        notLive.forEach { next ->
            val held = HeldPrefsStore()
            val vm = NotificationsViewModel(held, access, FakePushSwitch(prefs), SDK)
            vm.onOrderStatus("validando")
            assertFalse(next, vm.state.value.sheetVisible)

            vm.onOrderStatus(next)
            held.release()

            assertFalse(next, vm.state.value.sheetVisible)
            assertFalse(next, held.flow.value.offered)
        }
    }

    @Test
    fun `un pedido que sigue vivo con la lectura pendiente si muestra la hoja al terminar`() {
        val held = HeldPrefsStore()
        val vm = NotificationsViewModel(held, access, FakePushSwitch(prefs), SDK)
        vm.onOrderStatus("validando")
        vm.onOrderStatus("pending_acceptance")

        held.release()

        assertTrue(vm.state.value.sheetVisible)
    }

    private companion object {
        const val SDK = 34
    }
}
