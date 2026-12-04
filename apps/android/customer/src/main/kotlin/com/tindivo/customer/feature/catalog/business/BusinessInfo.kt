package com.tindivo.customer.feature.catalog.business

import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneId

/** Cómo recibe sus pedidos el negocio (según `accepts_web_delivery` y `accepts_web_pickup`). */
internal enum class Modality { Delivery, Pickup }

/**
 * Un día del horario de la hoja. [shifts] viene ya en `HH:MM–HH:MM`; sin turnos (o con el día apagado) el día está
 * [closed] y la hoja escribe «Cerrado». [today] es el día de Lima, no el del teléfono ni el UTC.
 */
internal data class WeekRowUi(
    val day: String,
    val shifts: List<String>,
    val today: Boolean,
) {
    val closed: Boolean get() = shifts.isEmpty()
}

/**
 * Lo que enseña la hoja «Información del negocio» (CUS-CAT-021, CUS-CAT-027). A propósito no tiene ningún teléfono ni
 * WhatsApp: la información del negocio no lleva contacto (CUS-CAT-026).
 */
internal data class BusinessInfoUi(
    val name: String,
    val address: String?,
    val latitude: Double?,
    val longitude: Double?,
    val week: List<WeekRowUi>,
    val modalities: List<Modality>,
) {
    /** Hay un punto válido: sin él no hay mapa ni «Cómo llegar». */
    val hasLocation: Boolean get() = geoUri(latitude, longitude, name) != null
}

internal fun BusinessDetailUi.toInfo(now: Instant): BusinessInfoUi =
    BusinessInfoUi(
        name = name,
        address = address,
        latitude = latitude,
        longitude = longitude,
        week = weekRows(schedule, now),
        modalities = modalitiesOf(delivery = acceptsDelivery, pickup = acceptsPickup),
    )

/**
 * Los 7 días de lunes a domingo, con hoy (en Lima) marcado. Sin ninguna fila de horario devuelve `[]`: el negocio no
 * publicó horario y la hoja lo dice, en vez de escribir «Cerrado» siete veces.
 */
internal fun weekRows(
    schedule: List<ScheduleDayUi>,
    now: Instant,
): List<WeekRowUi> {
    if (schedule.isEmpty()) return emptyList()
    val byDay = schedule.associateBy { it.dayOfWeek }
    val today = now.atZone(LIMA).dayOfWeek.value - 1
    return DAY_LABELS.mapIndexed { index, label ->
        WeekRowUi(label, shiftLabels(byDay[index]), today = index == today)
    }
}

private fun shiftLabels(row: ScheduleDayUi?): List<String> {
    if (row == null || !row.isOpen) return emptyList()
    return listOf(row.shift1Start to row.shift1End, row.shift2Start to row.shift2End).mapNotNull { (from, to) ->
        val start = from?.let(::hhmm) ?: return@mapNotNull null
        val end = to?.let(::hhmm) ?: return@mapNotNull null
        "$start–$end"
    }
}

/** `18:00:00` → `18:00`; lo que no tiene forma de hora se descarta. */
private fun hhmm(value: String): String? = HHMM.matchEntire(value)?.let { "${it.groupValues[1]}:${it.groupValues[2]}" }

internal fun modalitiesOf(
    delivery: Boolean,
    pickup: Boolean,
): List<Modality> = listOfNotNull(Modality.Delivery.takeIf { delivery }, Modality.Pickup.takeIf { pickup })

/**
 * `geo:lat,lng?q=lat,lng(Nombre)`: el intent que abre cualquier app de mapas con el pin y el nombre. `null` si no hay
 * un punto válido (falta una coordenada, no es un número o sale de rango).
 */
internal fun geoUri(
    latitude: Double?,
    longitude: Double?,
    label: String,
): String? {
    if (latitude == null || longitude == null) return null
    if (!latitude.isFinite() || !longitude.isFinite()) return null
    if (latitude !in -MAX_LAT..MAX_LAT || longitude !in -MAX_LNG..MAX_LNG) return null
    val point = "$latitude,$longitude"
    val name = URLEncoder.encode(label, "UTF-8").replace("+", "%20")
    return "geo:$point?q=$point($name)"
}

/** El mismo punto en la web de Google Maps, por si el teléfono no tiene ninguna app que abra `geo:`. */
internal fun webMapsUri(
    latitude: Double,
    longitude: Double,
): String = "https://www.google.com/maps/search/?api=1&query=$latitude,$longitude"

private val DAY_LABELS = listOf("Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo")
private val HHMM = Regex("""^(\d{2}):(\d{2})(?::\d{2})?$""")
private val LIMA: ZoneId = ZoneId.of("America/Lima")
private const val MAX_LAT = 90.0
private const val MAX_LNG = 180.0
