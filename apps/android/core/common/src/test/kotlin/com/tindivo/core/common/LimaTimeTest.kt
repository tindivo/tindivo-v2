package com.tindivo.core.common

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter

/** Los mismos casos que `packages/contracts/src/__tests__/service-date.test.ts`, con instantes UTC a propósito. */
class LimaTimeTest {
    private fun at(iso: String): Instant = Instant.parse(iso)

    private fun day(iso: String): LocalDate = LocalDate.parse(iso)

    @Test
    fun `la zona es America Lima y el corte es a las 5`() {
        assertEquals("America/Lima", LIMA.id)
        assertEquals(5, SERVICE_DAY_START_HOUR)
    }

    @Test
    fun `de tarde y de noche la jornada es el dia de Lima`() {
        assertEquals(day("2026-08-20"), serviceDate(at("2026-08-20T23:00:00Z")))
        assertEquals(day("2026-08-20"), serviceDate(at("2026-08-21T04:59:00Z")))
    }

    @Test
    fun `pasada la medianoche la jornada no cambia`() {
        assertEquals(day("2026-08-20"), serviceDate(at("2026-08-21T05:30:00Z")))
        assertEquals(day("2026-08-20"), serviceDate(at("2026-08-21T09:59:00Z")))
    }

    @Test
    fun `a las 05 00 de Lima empieza la jornada siguiente`() {
        assertEquals(day("2026-08-21"), serviceDate(at("2026-08-21T10:00:00Z")))
    }

    @Test
    fun `el corte cruza el cambio de mes y de anio`() {
        assertEquals(day("2026-08-31"), serviceDate(at("2026-09-01T05:30:00Z")))
        assertEquals(day("2026-12-31"), serviceDate(at("2027-01-01T05:30:00Z")))
    }

    @Test
    fun `pares de borde del cruce de mes y de anio`() {
        assertEquals(day("2026-08-31"), serviceDate(at("2026-09-01T09:59:00Z")))
        assertEquals(day("2026-09-01"), serviceDate(at("2026-09-01T10:00:00Z")))
        assertEquals(day("2026-12-31"), serviceDate(at("2027-01-01T09:59:00Z")))
        assertEquals(day("2027-01-01"), serviceDate(at("2027-01-01T10:00:00Z")))
    }

    @Test
    fun `serviceDayStart es las 05 00 de Lima de la jornada en curso`() {
        val iso = DateTimeFormatter.ISO_OFFSET_DATE_TIME
        assertEquals("2026-08-20T05:00:00-05:00", iso.format(serviceDayStart(at("2026-08-20T23:00:00Z"))))
        assertEquals("2026-08-20T05:00:00-05:00", iso.format(serviceDayStart(at("2026-08-21T05:30:00Z"))))
    }

    @Test
    fun `serviceDayStart es anterior o igual al instante y la ventana no pasa de 24 horas`() {
        listOf(
            "2026-08-20T23:00:00Z",
            "2026-08-21T04:59:00Z",
            "2026-08-21T05:30:00Z",
            "2026-08-21T09:59:00Z",
            "2026-08-21T10:00:00Z",
        ).forEach {
            val instant = at(it)
            val start = serviceDayStart(instant).toInstant()
            assertTrue(it, start <= instant)
            assertTrue(
                it,
                java.time.Duration
                    .between(start, instant)
                    .toHours() < 24,
            )
        }
    }

    @Test
    fun `serviceDateRange de 7 14 y 30 dias incluye la jornada de hoy`() {
        val noche = at("2026-10-12T04:30:00Z") // 23:30 Lima del 11
        assertEquals(ServiceWindow(day("2026-10-05"), day("2026-10-11")), serviceDateRange(7, noche))
        assertEquals(ServiceWindow(day("2026-09-28"), day("2026-10-11")), serviceDateRange(14, noche))
        assertEquals(ServiceWindow(day("2026-09-12"), day("2026-10-11")), serviceDateRange(30, noche))
    }

    @Test
    fun `serviceDateRange de madrugada usa la jornada anterior y cruza mes, anio y bisiesto`() {
        assertEquals(day("2026-10-11"), serviceDateRange(7, at("2026-10-12T07:00:00Z")).to)
        assertEquals(
            ServiceWindow(day("2026-12-28"), day("2027-01-03")),
            serviceDateRange(7, at("2027-01-03T17:00:00Z")),
        )
        assertEquals(day("2028-02-29"), serviceDateRange(2, at("2028-03-01T17:00:00Z")).from)
    }

    @Test(expected = IllegalArgumentException::class)
    fun `serviceDateRange exige al menos un dia`() {
        serviceDateRange(0, at("2026-10-12T07:00:00Z"))
    }
}
