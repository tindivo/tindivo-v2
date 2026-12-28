package com.tindivo.customer.feature.orders

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.onNodeWithText
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/** C1P-R1-002: la pastilla del plazo de pago se pone roja en el último tercio, con tope de 3 minutos (CUS-TRK-005). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
internal class PrepayPillColorTest : PrepayLiveScreenBase() {
    /** El fondo de la pastilla con [text]: la esquina de su texto, donde no hay letras. */
    private fun pillColor(text: String): Color = composeRule.onNodeWithText(text).captureToImage().toPixelMap()[0, 0]

    /** Deja [leftSeconds] del plazo en el reloj y vuelve a la vista, como al regresar de Yape. */
    private fun leave(
        leftSeconds: Long,
        totalMinutes: Int,
    ) {
        nanos = START_NANOS + (totalMinutes * SECONDS_PER_MINUTE - leftSeconds) * NANOS_PER_SECOND
        composeRule.runOnIdle { checkNotNull(opened).onForeground() }
        composeRule.waitForIdle()
    }

    private fun assertTurnsRedAt(
        totalMinutes: Int,
        before: Pair<Long, String>,
        at: Pair<Long, String>,
        after: Pair<Long, String>,
    ) {
        answer(prepayInfo())
        mount(prepaidOrder(totalMinutes))
        leave(before.first, totalMinutes)
        assertEquals("$totalMinutes min, justo antes", calmColor, pillColor(before.second))
        leave(at.first, totalMinutes)
        assertEquals("$totalMinutes min, en el umbral", urgentColor, pillColor(at.second))
        leave(after.first, totalMinutes)
        assertEquals("$totalMinutes min, después", urgentColor, pillColor(after.second))
        assertEquals(PrepayCountdown.Remaining(minutesOf(after.first), urgent = true), opened?.state?.value?.countdown)
    }

    private fun minutesOf(seconds: Long) = (seconds + SECONDS_PER_MINUTE - 1) / SECONDS_PER_MINUTE

    @Test
    fun `C1P-R1-002 con 15 min la pastilla se pone roja en 180 s`() =
        assertTurnsRedAt(15, 181L to "Te quedan 4 min", 180L to "Te quedan 3 min", 179L to "Te quedan 3 min")

    @Test
    fun `C1P-R1-002 con 8 min la pastilla se pone roja en 160 s`() =
        assertTurnsRedAt(8, 161L to "Te quedan 3 min", 160L to "Te quedan 3 min", 159L to "Te quedan 3 min")

    @Test
    fun `C1P-R1-002 con 3 min la pastilla se pone roja en 60 s`() =
        assertTurnsRedAt(3, 61L to "Te quedan 2 min", 60L to "Te queda 1 min", 59L to "Te queda 1 min")
}
