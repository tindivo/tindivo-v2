package com.tindivo.customer.push

import androidx.lifecycle.ViewModelStore
import com.tindivo.customer.support.FaultyDataStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * C3-R1-3: la respuesta a la hoja de avisos vale en todas las pantallas aunque su escritura falle, se guarda cuando el
 * disco vuelve, y la hoja no se ofrece dos veces ni reabriendo la app. Con el almacén real sobre un disco que falla.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class NotificationsAnswerRecoveryTest {
    private lateinit var disk: FaultyDataStore<NotificationPrefsSnapshot>
    private lateinit var process: CoroutineScope
    private lateinit var prefs: NotificationPrefsStore
    private val push = FakePushSwitch(MemoryPrefsStore())

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        newPhone()
    }

    @After
    fun tearDown() {
        process.cancel()
        Dispatchers.resetMain()
    }

    private fun newPhone() {
        disk = FaultyDataStore(NotificationPrefsSnapshot())
        startProcess()
    }

    private fun startProcess() {
        process = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        prefs = DataStoreNotificationPrefsStore(disk, process)
    }

    /** El proceso muere (con lo que tenía en memoria) y la app se vuelve a abrir. */
    private fun restart() {
        process.cancel()
        startProcess()
    }

    private val saved get() = disk.disk.value.prefs

    private fun openOrder(status: String = "validando"): NotificationsViewModel {
        val vm = NotificationsViewModel(prefs, FakeNotificationAccess(granted = false), push, SDK)
        vm.onOrderStatus(status)
        return vm
    }

    private fun TestScope.advance(millis: Long) {
        advanceTimeBy(millis)
        runCurrent()
    }

    private val answers =
        listOf<Pair<String, (NotificationsViewModel) -> Unit>>(
            "Ahora no" to { it.decline() },
            "Sí, activar" to { it.accept() },
        )

    @Test
    fun `falla una sola escritura de la respuesta, se cierra la pantalla y otro pedido no vuelve a preguntar`() =
        runTest {
            for ((label, answer) in answers) {
                newPhone()
                val owner = ViewModelStore()
                val first = openOrder().also { owner.put("pedido", it) }
                assertTrue(label, first.state.value.sheetVisible)

                disk.failWrites = true
                answer(first)
                disk.failWrites = false
                owner.clear()

                assertFalse(label, openOrder("preparing").state.value.sheetVisible)
                advance(ONE_MINUTE_MILLIS)
                assertTrue(label, saved.offered)
                assertEquals(label, label == "Sí, activar", saved.enabled)

                restart()
                assertFalse("$label: reabierta", openOrder("confirmed").state.value.sheetVisible)
            }
        }

    @Test
    fun `si el proceso muere antes de recuperar la respuesta, la hoja tampoco vuelve`() =
        runTest {
            for ((label, answer) in answers) {
                newPhone()
                val vm = openOrder()
                disk.failWrites = true
                answer(vm)
                restart()
                disk.failWrites = false

                assertFalse(label, openOrder("preparing").state.value.sheetVisible)
            }
        }

    @Test
    fun `la respuesta se sigue intentando guardar aunque el disco tarde horas`() =
        runTest {
            val vm = openOrder()
            disk.failWrites = true
            vm.decline()
            advance(TEN_HOURS_MILLIS)
            assertTrue(saved.enabled)

            disk.failWrites = false
            advance(TEN_MINUTES_MILLIS)
            assertEquals(NotificationPrefs(offered = true, enabled = false), saved)
        }

    @Test
    fun `la respuesta atrasada no pisa lo que la persona cambio despues`() =
        runTest {
            val vm = openOrder()
            disk.failWrites = true
            vm.decline()
            assertFalse(prefs.current().enabled)
            disk.failWrites = false

            prefs.update { it.copy(enabled = true) }
            assertTrue(prefs.current().enabled)
            advance(TEN_MINUTES_MILLIS)

            assertEquals(NotificationPrefs(offered = true, enabled = true), saved)
        }

    @Test
    fun `si el disco no deja anotar que se ofrece, no se ofrece, y sale con el siguiente estado cuando deja`() =
        runTest {
            disk.failWrites = true
            val vm = openOrder()
            assertFalse(vm.state.value.sheetVisible)

            disk.failWrites = false
            vm.onOrderStatus("pending_acceptance")
            assertTrue(vm.state.value.sheetVisible)
            assertTrue("Anotado antes de responder", saved.offered)
        }

    @Test
    fun `C3-E-R1-04 salir de la pantalla con la hoja a la vista cuenta como ofrecida, tambien al reabrir`() =
        runTest {
            val owner = ViewModelStore()
            openOrder().also { owner.put("pedido", it) }

            owner.clear()

            assertEquals(NotificationPrefs(offered = true), saved)
            assertFalse(openOrder().state.value.sheetVisible)
            restart()
            assertFalse("reabierta", openOrder("confirmed").state.value.sheetVisible)
        }

    @Test
    fun `C3-E-R1-04 si la pantalla se cierra antes de que la hoja se vea, no cuenta y sale con el siguiente pedido`() =
        runTest {
            val owner = ViewModelStore()
            val held = CompletableDeferred<Unit>()
            disk.holdWrites = held
            val vm = openOrder().also { owner.put("pedido", it) }
            assertFalse(vm.state.value.sheetVisible)

            owner.clear()
            held.complete(Unit)
            disk.holdWrites = null
            advance(ONE_MINUTE_MILLIS)

            assertEquals(NotificationPrefs(), saved)
            assertTrue(openOrder().state.value.sheetVisible)
        }

    @Test
    fun `con la hoja a la vista no sale ademas la franja, y sale al responder`() =
        runTest {
            val vm = openOrder()
            assertNull(vm.state.value.banner)

            vm.decline()

            assertEquals(BannerExit.OpenAccount, vm.state.value.banner)
        }

    private companion object {
        const val SDK = 34
        const val ONE_MINUTE_MILLIS = 60_000L
        const val TEN_MINUTES_MILLIS = 600_000L
        const val TEN_HOURS_MILLIS = 36_000_000L
    }
}
