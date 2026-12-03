package com.tindivo.core.common

import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/** La zona de Lima, única. Perú no aplica horario de verano: es UTC−5 siempre, pero no se resta a mano. */
val LIMA: ZoneId = ZoneId.of("America/Lima")

/** Hora a la que arranca la jornada, en el reloj de Lima (`SERVICE_DAY_START_HOUR` de `service-date.ts`, migración 0154). */
const val SERVICE_DAY_START_HOUR = 5

/**
 * La jornada operativa (no la fecha de calendario) a la que pertenece [at]: antes de las 05:00 de Lima es el día
 * ANTERIOR, porque la madrugada pertenece a la noche que la trajo. Espejo de `serviceDate` en
 * `packages/contracts/src/service-date.ts` y de `current_service_date` en la base. El corte no se toca aquí sin
 * cambiar también esas dos mitades.
 */
fun serviceDate(at: Instant): LocalDate {
    val lima = at.atZone(LIMA)
    return if (lima.hour >= SERVICE_DAY_START_HOUR) lima.toLocalDate() else lima.toLocalDate().minusDays(1)
}

/** El instante en que empezó la jornada de [at]: las 05:00 de Lima de [serviceDate]. Espejo de `serviceDayStart`. */
fun serviceDayStart(at: Instant): ZonedDateTime =
    ZonedDateTime.of(serviceDate(at), LocalTime.of(SERVICE_DAY_START_HOUR, 0), LIMA)

/**
 * Ventana de [days] jornadas que termina en la jornada de [at] (inclusive): `from = to − (days − 1)`. Espejo de
 * `serviceDateRange`. Para [days] menor que 1 lanza `IllegalArgumentException`: el espejo web no lo valida, pero un
 * rango vacío o invertido aquí sería un error de quien llama.
 */
fun serviceDateRange(
    days: Int,
    at: Instant,
): ServiceWindow {
    require(days >= 1) { "days debe ser al menos 1" }
    val to = serviceDate(at)
    return ServiceWindow(from = to.minusDays((days - 1).toLong()), to = to)
}

/** Ventana de jornadas, ambos extremos incluidos (`{ from, to }` de `serviceDateRange`). */
data class ServiceWindow(
    val from: LocalDate,
    val to: LocalDate,
)
