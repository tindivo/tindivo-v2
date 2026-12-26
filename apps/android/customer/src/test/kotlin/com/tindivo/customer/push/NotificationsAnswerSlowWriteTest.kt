package com.tindivo.customer.push

import androidx.datastore.core.DataStore
import androidx.lifecycle.ViewModelStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Lote C3 (Codex, Ronda 1, sin concluir): la respuesta a la hoja de avisos tarda en llegar al disco. Mientras tanto la
 * lectura todavía dice «no ofrecida», y un cambio de estado del pedido no puede hacer reaparecer una hoja ya respondida.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class NotificationsAnswerSlowWriteTest {
    /**
     * Como DataStore: las escrituras van en fila y la lectura da lo último escrito, sin esperar a la que está en curso.
     * Con [hold], la siguiente escritura se queda esperando hasta [release].
     */
    private class SlowDisk : DataStore<NotificationPrefsSnapshot> {
        override val data = MutableStateFlow(NotificationPrefsSnapshot())
        private val queue = Mutex()
        private var gate: CompletableDeferred<Unit>? = null

        fun hold() {
            gate = CompletableDeferred()
        }

        fun release() {
            gate?.complete(Unit)
            gate = null
        }

        override suspend fun updateData(
            transform: suspend (t: NotificationPrefsSnapshot) -> NotificationPrefsSnapshot,
        ): NotificationPrefsSnapshot =
            queue.withLock {
                val next = transform(data.value)
                // Lo que no cambia nada no se escribe: no espera al disco.
                if (next != data.value) gate?.await()
                data.value = next
                next
            }
    }

    private val disk = SlowDisk()
    private val prefs by lazy { DataStoreNotificationPrefsStore(disk, CoroutineScope(Dispatchers.Main)) }
    private val access = FakeNotificationAccess(granted = false)
    private val push = FakePushSwitch(MemoryPrefsStore())

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel() = NotificationsViewModel(prefs, access, push, SDK)

    private val answers =
        listOf<Pair<String, (NotificationsViewModel) -> Unit>>(
            "Ahora no" to { it.decline() },
            "Sí, activar" to { it.accept() },
        )

    @Test
    fun `respondida con la escritura en curso, un cambio de estado no la hace reaparecer`() {
        for ((label, answer) in answers) {
            disk.data.value = NotificationPrefsSnapshot()
            val vm = viewModel()
            vm.onOrderStatus("validando")
            assertTrue(label, vm.state.value.sheetVisible)
            disk.hold()
            answer(vm)

            vm.onOrderStatus("pending_acceptance")
            assertFalse("$label: con la escritura en curso", vm.state.value.sheetVisible)

            disk.release()
            assertFalse("$label: ya guardada", vm.state.value.sheetVisible)
            assertTrue(label, disk.data.value.prefs.offered)
        }
    }

    @Test
    fun `respondida con la escritura en curso, otro pedido que se abre tampoco la muestra`() {
        val first = viewModel()
        first.onOrderStatus("validando")
        disk.hold()
        first.decline()

        val second = viewModel()
        second.onOrderStatus("preparing")
        assertFalse(second.state.value.sheetVisible)

        disk.release()
        assertFalse(second.state.value.sheetVisible)
    }

    @Test
    fun `cerrar la pantalla justo despues de responder no pierde la respuesta`() {
        for ((label, answer) in answers) {
            disk.data.value = NotificationPrefsSnapshot()
            val owner = ViewModelStore()
            val vm = viewModel().also { owner.put("avisos", it) }
            vm.onOrderStatus("validando")
            disk.hold()
            answer(vm)

            owner.clear()
            disk.release()

            assertTrue(label, disk.data.value.prefs.offered)
        }
    }

    private companion object {
        const val SDK = 34
    }
}
