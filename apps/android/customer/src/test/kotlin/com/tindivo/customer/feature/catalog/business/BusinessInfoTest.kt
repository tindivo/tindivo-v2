package com.tindivo.customer.feature.catalog.business

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigDecimal
import java.time.OffsetDateTime

/** La hoja «Información del negocio» (CUS-CAT-021, CUS-CAT-027): horario de la semana, modalidades y «Cómo llegar». */
class BusinessInfoTest {
    private fun at(
        date: String,
        time: String,
    ) = OffsetDateTime.parse("${date}T$time:00-05:00").toInstant()

    private fun day(
        dow: Int,
        open: Boolean = true,
        s1: Pair<String, String>? = "18:00" to "23:00",
        s2: Pair<String, String>? = null,
    ) = ScheduleDayUi(dow, open, s1?.first, s1?.second, s2?.first, s2?.second)

    /** Lunes cerrado; martes con dos turnos (con segundos, como los manda el servidor); el resto, de 18 a 23. */
    private val week =
        listOf(
            day(0, open = false, s1 = null),
            day(1, s1 = "11:00:00" to "15:00:00", s2 = "19:00:00" to "22:30:00"),
            day(2),
            day(3),
            day(4),
            day(5),
            day(6),
        )

    @Test
    fun `el horario trae los 7 dias en orden, de lunes a domingo`() {
        val rows = weekRows(week, at("2026-07-07", "12:00"))

        assertEquals(
            listOf("Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"),
            rows.map { it.day },
        )
    }

    @Test
    fun `el dia sin turno o cerrado dice Cerrado y el de dos turnos los lista sin segundos`() {
        val rows = weekRows(week, at("2026-07-07", "12:00"))

        assertTrue(rows[0].closed)
        assertEquals(emptyList<String>(), rows[0].shifts)
        assertEquals(listOf("11:00–15:00", "19:00–22:30"), rows[1].shifts)
        assertFalse(rows[1].closed)
    }

    @Test
    fun `un dia que falta en el horario cuenta como cerrado`() {
        val rows = weekRows(listOf(day(2)), at("2026-07-07", "12:00"))

        assertEquals(7, rows.size)
        assertTrue(rows[0].closed)
        assertFalse(rows[2].closed)
    }

    @Test
    fun `solo hoy va resaltado y hoy es el dia de Lima`() {
        // Martes 2026-07-07, 12:00 en Lima.
        val rows = weekRows(week, at("2026-07-07", "12:00"))
        assertEquals(listOf(1), rows.indices.filter { rows[it].today })
    }

    @Test
    fun `a las 23-30 de Lima ya es manana en UTC pero hoy sigue siendo el de Lima`() {
        // Martes 23:30 en Lima = miércoles 04:30 UTC. Resaltar el día UTC marcaría el miércoles.
        val rows = weekRows(week, at("2026-07-07", "23:30"))
        assertEquals(listOf(1), rows.indices.filter { rows[it].today })
        // Domingo 23:30 Lima = lunes UTC.
        val sunday = weekRows(week, at("2026-07-12", "23:30"))
        assertEquals(listOf(6), sunday.indices.filter { sunday[it].today })
    }

    @Test
    fun `un turno que cruza medianoche se muestra entero en su dia y el siguiente no lo hereda`() {
        // Sábado 18:00–02:00; el domingo tiene su propio turno 11:00–16:00 y el lunes está cerrado.
        val nightly =
            listOf(
                day(5, s1 = "18:00" to "02:00"),
                day(6, s1 = "11:00" to "16:00"),
                day(0, open = false, s1 = null),
            )

        val rows = weekRows(nightly, at("2026-07-11", "20:00"))

        assertEquals(listOf("18:00–02:00"), rows[5].shifts)
        assertEquals(listOf("11:00–16:00"), rows[6].shifts)
        assertTrue(rows[0].closed)
    }

    @Test
    fun `el turno de madrugada del dia anterior no abre ni cambia el dia siguiente cerrado`() {
        // Domingo 18:00–02:00 y lunes cerrado: el lunes sigue diciendo Cerrado aunque a la 1:00 de Lima aún atienda.
        val nightly = listOf(day(6, s1 = "18:00" to "02:00"), day(0, open = false, s1 = null))

        val rows = weekRows(nightly, at("2026-07-13", "01:00"))

        assertEquals(listOf("18:00–02:00"), rows[6].shifts)
        assertTrue(rows[0].closed)
        // Hoy es lunes (el día de Lima), no el domingo en que empezó el turno.
        assertEquals(listOf(0), rows.indices.filter { rows[it].today })
    }

    @Test
    fun `sin horario publicado no hay filas`() {
        assertEquals(emptyList<WeekRowUi>(), weekRows(emptyList(), at("2026-07-07", "12:00")))
    }

    @Test
    fun `modalidades segun lo que acepta la web y ninguna si no acepta ninguna`() {
        assertEquals(listOf(Modality.Delivery, Modality.Pickup), modalitiesOf(delivery = true, pickup = true))
        assertEquals(listOf(Modality.Pickup), modalitiesOf(delivery = false, pickup = true))
        assertEquals(listOf(Modality.Delivery), modalitiesOf(delivery = true, pickup = false))
        assertEquals(emptyList<Modality>(), modalitiesOf(delivery = false, pickup = false))
    }

    @Test
    fun `Como llegar es un geo con las coordenadas y el nombre del negocio`() {
        val uri = requireNotNull(geoUri(-9.1234567, -77.7654321, "Pollería Don Lucho"))

        assertTrue(uri.startsWith("geo:-9.1234567,-77.7654321?q=-9.1234567,-77.7654321("))
        assertTrue(uri.endsWith(")"))
        assertFalse("sin espacios ni signos sin codificar", uri.contains(' '))
        assertTrue(uri.contains("Poller%C3%ADa%20Don%20Lucho"))
    }

    @Test
    fun `sin coordenadas validas no hay Como llegar`() {
        assertNull(geoUri(null, -77.0, "X"))
        assertNull(geoUri(-9.0, null, "X"))
        assertNull(geoUri(91.0, -77.0, "X"))
        assertNull(geoUri(-9.0, 181.0, "X"))
        assertNull(geoUri(Double.NaN, -77.0, "X"))
    }

    @Test
    fun `la hoja no expone ningun telefono ni WhatsApp`() {
        val info =
            BusinessDetailUi(
                id = "x",
                name = "La Florencia",
                tagline = null,
                logoUrl = null,
                bannerUrl = null,
                accent = null,
                categories = emptyList(),
                schedule = week,
                whatsappNumber = "+51987654321",
                address = "Jr. Lima 123",
                latitude = -9.1,
                longitude = -77.7,
                acceptsDelivery = true,
            ).toInfo(at("2026-07-07", "12:00"))

        assertEquals("Jr. Lima 123", info.address)
        // El modelo de la hoja no tiene ningún campo de contacto: CUS-CAT-026.
        assertFalse(info.toString().contains("987654321"))
    }

    @Test
    fun `una fila de plato se atenua si el negocio esta cerrado aunque el plato este disponible`() {
        val dish = dish()

        assertFalse(rowDimmed(dish, closed = false))
        assertTrue(rowDimmed(dish, closed = true))
    }

    @Test
    fun `un plato agotado o fuera de su turno se atenua aunque el negocio este abierto`() {
        assertTrue(rowDimmed(dish().copy(available = false), closed = false))
        assertTrue(rowDimmed(dish().copy(outsideWindow = "Solo sáb"), closed = false))
    }

    @Test
    fun `una fila de un negocio cerrado no responde al toque`() {
        val dish = dish()

        assertFalse(rowTappable(dish, closed = true, hasClick = true))
        assertFalse(rowTappable(dish, closed = false, hasClick = false))
        assertTrue(rowTappable(dish, closed = false, hasClick = true))
    }

    private fun dish() =
        MenuItemUi(
            "p1",
            "Pollo",
            null,
            "S/ 18.00",
            BigDecimal("18.00"),
            emptyList(),
            null,
            true,
            DishWindow(null, null, null),
        )
}
