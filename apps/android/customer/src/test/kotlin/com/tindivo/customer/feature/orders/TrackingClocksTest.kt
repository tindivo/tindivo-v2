package com.tindivo.customer.feature.orders

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Duration
import java.time.Instant

class TrackingClocksTest {
    private val start = Instant.parse("2026-11-19T15:00:00Z")
    private val travel = TravelRange(min = 20, max = 25)

    private fun after(minutes: Long): Instant = start.plus(Duration.ofMinutes(minutes))

    @Test
    fun `CA-TRK-05 la cuenta atras se escribe m dos puntos ss como la web`() {
        assertEquals("5:00", clockLabel(300))
        assertEquals("2:05", clockLabel(125))
        assertEquals("0:07", clockLabel(7))
        assertEquals("0:00", clockLabel(0))
        assertEquals("12:30", clockLabel(750))
    }

    @Test
    fun `CA-TRK-04 el estimado es un rango de minutos desde ahora`() {
        val ready = after(10)
        assertEquals(EtaView.Range(30, 35), etaOf(etaStageOf("preparing"), false, false, ready, travel, start))
        assertEquals(EtaView.Range(20, 25), etaOf(etaStageOf("preparing"), false, false, ready, travel, after(10)))
    }

    @Test
    fun `CA-TRK-04 un rango igual es un solo valor y el minimo vencido es en cualquier momento`() {
        assertEquals(
            EtaView.Single(12),
            etaOf(etaStageOf("preparing"), false, false, after(12), TravelRange(0, 0), start),
        )
        assertEquals(EtaView.Anytime, etaOf(etaStageOf("picked_up"), false, false, start, travel, after(30)))
    }

    @Test
    fun `CA-TRK-04 en recojo no se suma trayecto y listo para recoger dice ya esta listo`() {
        assertEquals(EtaView.Single(10), etaOf(etaStageOf("preparing"), true, false, after(10), travel, start))
        assertEquals(EtaView.Ready, etaOf(etaStageOf("ready_for_pickup"), true, false, null, null, start))
    }

    @Test
    fun `CA-TRK-04 con el motorizado en la puerta o en un estado terminal no se muestra`() {
        assertNull(etaOf(etaStageOf("picked_up"), false, true, after(10), travel, start))
        assertNull(etaOf(etaStageOf("delivered"), false, false, after(10), travel, start))
        assertNull(etaOf(etaStageOf("cancelled"), false, false, after(10), travel, start))
    }

    @Test
    fun `CA-TRK-04 sin base de calculo no se muestra nada`() {
        assertNull(etaOf(etaStageOf("preparing"), false, false, null, travel, start))
        assertNull(etaOf(etaStageOf("preparing"), false, false, after(10), null, start))
    }
}
