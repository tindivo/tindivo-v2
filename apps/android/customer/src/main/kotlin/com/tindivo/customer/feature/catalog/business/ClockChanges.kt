package com.tindivo.customer.feature.catalog.business

import com.tindivo.core.common.LIMA
import java.time.Instant

/**
 * Cuándo puede volver a cambiar, solo por la hora, lo que dice esta carta después de [now]: el siguiente inicio o fin de
 * un turno o de la franja de un plato, o la medianoche («abre mañana» pasa a «abre hoy»). `null` si nada depende de la
 * hora. Quien espera hasta ese momento vuelve a preguntar entonces: no hace falta mirar el reloj a cada rato.
 */
internal fun BusinessDetailUi.nextClockChange(now: Instant): Instant? {
    val minutes = scheduleMinutes(schedule) + categories.flatMap { it.items }.flatMap { it.window.clockMinutes() }
    val today = now.atZone(LIMA).toLocalDate()
    return listOf(today, today.plusDays(1))
        .flatMap { day -> minutes.map { day.atStartOfDay(LIMA).plusMinutes(it.toLong()).toInstant() } }
        .filter { it > now }
        .minOrNull()
}
