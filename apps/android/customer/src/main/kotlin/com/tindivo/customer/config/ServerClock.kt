package com.tindivo.customer.config

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import java.time.Clock
import java.time.Instant
import java.time.format.DateTimeParseException

/**
 * La hora de ahora según el servidor: la que trae `GET /config` al abrir la app y al volver a ella, contada desde ahí con
 * el reloj monótono ([nanos]), así que un celular con la hora mal puesta no la mueve. Mientras el servidor no haya dado
 * ninguna, es la del celular ([device]).
 */
class ServerClock(
    private val device: Clock,
    private val nanos: () -> Long = System::nanoTime,
) {
    private data class Anchor(
        val server: Instant,
        val nanos: Long,
    )

    private val anchor = MutableStateFlow<Anchor?>(null)

    /** Emite al suscribirse y cada vez que el servidor da su hora: una espera ya calculada se vuelve a calcular. */
    val corrections: Flow<Unit> = anchor.map { }

    fun instant(): Instant = anchor.value?.let { it.server.plusNanos(nanos() - it.nanos) } ?: device.instant()

    /** Anota la hora [serverTime] recién recibida; una que no se puede leer se ignora. */
    fun sync(serverTime: String) {
        val server =
            try {
                Instant.parse(serverTime)
            } catch (ignored: DateTimeParseException) {
                return
            }
        anchor.value = Anchor(server, nanos())
    }
}
