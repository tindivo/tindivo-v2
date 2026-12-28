package com.tindivo.customer.feature.orders

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Lo que la pantalla del comprobante decide al mostrar: cuándo la cuenta atrás se pone roja y qué monto se copia. */
class PrepayPresentationTest {
    /** Lo que se ve cuando quedan [leftMillis] de un plazo de pago de [totalMinutes]. */
    private fun countdown(
        totalMinutes: Int,
        leftMillis: Long,
    ): PrepayCountdown {
        val totalSeconds = totalMinutes * 60L
        val wait = CurrentWait(WaitKind.Payment, totalMinutes, totalSeconds, anchorNanos = 0)
        return countdownAt(wait, nowNanos = (totalSeconds * 1_000 - leftMillis) * 1_000_000)
    }

    @Test
    fun `C1P-R1-002 la cuenta atras se pone roja en el ultimo tercio, con tope de 3 min y la frontera incluida`() {
        for ((totalMinutes, urgentFrom) in listOf(3 to 60_000L, 8 to 160_000L, 15 to 180_000L)) {
            val before = countdown(totalMinutes, urgentFrom + 1) as PrepayCountdown.Remaining
            val at = countdown(totalMinutes, urgentFrom) as PrepayCountdown.Remaining
            val after = countdown(totalMinutes, urgentFrom - 1) as PrepayCountdown.Remaining
            assertFalse("$totalMinutes min, justo antes", before.urgent)
            assertTrue("$totalMinutes min, en el umbral", at.urgent)
            assertTrue("$totalMinutes min, justo después", after.urgent)
        }
    }

    @Test
    fun `los minutos que se ven siguen redondeados hacia arriba, con o sin rojo`() {
        assertEquals(PrepayCountdown.Remaining(minutes = 15, urgent = false), countdown(15, 900_000))
        assertEquals(PrepayCountdown.Remaining(minutes = 3, urgent = true), countdown(15, 121_000))
        assertEquals(PrepayCountdown.Remaining(minutes = 3, urgent = false), countdown(8, 161_000))
        assertEquals(PrepayCountdown.Remaining(minutes = 1, urgent = true), countdown(3, 1))
        assertEquals(PrepayCountdown.Expired, countdown(3, 0))
    }

    @Test
    fun `el monto que se copia es solo el numero, sin S barra ni espacios`() {
        assertEquals("57.50", amountToCopy("S/ 57.50"))
        assertEquals("57.50", amountToCopy("S/57.50"))
        assertEquals("1234.00", amountToCopy("S/ 1,234.00"))
        assertEquals("30.00", amountToCopy("30.00"))
    }
}
