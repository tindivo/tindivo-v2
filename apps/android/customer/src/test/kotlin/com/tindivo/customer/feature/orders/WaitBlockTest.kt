package com.tindivo.customer.feature.orders

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.printToString
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.R
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration

/**
 * El bloque de espera vivo: el reloj sigue avanzando cuando cambia el plazo (C1) y TalkBack no lee una cifra vieja (C2).
 * El reloj monótono es falso y lo mueve la prueba; el tiempo de Compose se adelanta a mano.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class WaitBlockTest {
    @get:Rule
    val composeRule = createComposeRule()

    private var nanos = ANCHOR
    private var wait by mutableStateOf(CurrentWait(WaitKind.Validation, 1, 60, ANCHOR))

    private fun show(phone: String? = null) {
        composeRule.setContent {
            TindivoTheme {
                val current = wait
                WaitBlock(
                    wait = current,
                    copy = waitCopyOf(current.kind, prepaid = false, proofSent = false),
                    customerPhone = phone,
                    nanoClock = { nanos },
                )
            }
        }
    }

    /** Cambia el plazo desde el hilo de la interfaz y deja que Compose lo recomponga. */
    private fun change(next: CurrentWait) {
        composeRule.runOnIdle { wait = next }
        composeRule.waitForIdle()
    }

    private fun tick(seconds: Int) {
        repeat(seconds) {
            nanos += NANOS_PER_SECOND
            composeRule.mainClock.advanceTimeBy(MILLIS_PER_SECOND)
        }
    }

    private fun assertText(text: String) {
        try {
            composeRule.onNodeWithText(text).assertExists()
        } catch (e: AssertionError) {
            throw AssertionError(e.message + " :: " + composeRule.onRoot().printToString(), e)
        }
    }

    @Test
    fun `C1 el reloj sigue corriendo cuando el plazo cambia despues de vencer el primero`() {
        show()
        assertText("Quedan 1:00")
        tick(60)
        assertText("Confirmando…")

        // Cambia a otro plazo en el mismo bloque: la cuenta nueva arranca y sigue corriendo.
        change(CurrentWait(WaitKind.Acceptance, 2, 120, nanos))
        assertText("Quedan 2:00")
        tick(10)
        assertText("Quedan 1:50")
        tick(20)
        assertText("Quedan 1:30")
    }

    @Test
    fun `C1 un primer plazo que llega ya vencido y luego uno vivo no deja el reloj parado`() {
        wait = CurrentWait(WaitKind.Validation, 1, 0, ANCHOR)
        show()
        assertText("Confirmando…")
        tick(3)
        assertText("Confirmando…")

        change(CurrentWait(WaitKind.Acceptance, 2, 120, nanos))
        assertText("Quedan 2:00")
        tick(5)
        assertText("Quedan 1:55")
    }

    @Test
    fun `C2 la descripcion del titulo no lleva la cifra y el reloj no es region viva`() {
        wait = CurrentWait(WaitKind.Validation, 8, 480, ANCHOR)
        show()
        val title = composeRule.onNodeWithText("El restaurante está revisando tu pedido").fetchSemanticsNode()
        val described =
            title.config
                .getOrNull(SemanticsProperties.ContentDescription)
                .orEmpty()
                .joinToString(" ")
        assertFalse(described, Regex("""\d+:\d{2}""").containsMatchIn(described))

        val clock = composeRule.onNodeWithText("Quedan 8:00").fetchSemanticsNode()
        assertNull(clock.config.getOrNull(SemanticsProperties.LiveRegion))

        // Al volverse urgente, el título anuncia la fase y sigue sin cifra.
        tick(330)
        val urgent = composeRule.onNodeWithText("El restaurante está revisando tu pedido").fetchSemanticsNode()
        val urgentText =
            urgent.config
                .getOrNull(SemanticsProperties.ContentDescription)
                .orEmpty()
                .joinToString(" ")
        assertTrue(urgentText, urgentText.contains("Queda poco tiempo"))
        assertFalse(urgentText, Regex("""\d+:\d{2}""").containsMatchIn(urgentText))
    }

    @Test
    fun `C6 la nota escribe el celular del perfil sin +51 y de tres en tres`() {
        show(phone = "+51987654321")
        composeRule.onNodeWithText("987 654 321", substring = true).assertExists()
        composeRule.onNodeWithText("+51", substring = true).assertDoesNotExist()
    }

    @Test
    fun `C6 un celular que no se puede leer cuenta como que no lo hay`() {
        show(phone = "sin número")
        composeRule.onNodeWithText("sin número", substring = true).assertDoesNotExist()
        assertText(RuntimeEnvironment.getApplication().getString(R.string.order_wait_note_call_no_phone))
    }

    @Test
    fun `C3 el ancla es el reloj que sigue con el aparato dormido, no nanoTime`() {
        val before = monotonicNanos()
        ShadowSystemClock.advanceBy(Duration.ofSeconds(5))
        assertTrue(monotonicNanos() - before >= NANOS_PER_SECOND * 5)
        assertTrue(kotlin.math.abs(SystemClock.elapsedRealtimeNanos() - monotonicNanos()) < NANOS_PER_SECOND)
    }

    private companion object {
        const val ANCHOR = 1_000_000_000L
        const val NANOS_PER_SECOND = 1_000_000_000L
        const val MILLIS_PER_SECOND = 1_000L
    }
}
