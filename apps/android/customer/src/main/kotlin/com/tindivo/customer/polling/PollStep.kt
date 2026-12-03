package com.tindivo.customer.polling

import kotlinx.coroutines.flow.FlowCollector

/** Un paso del sondeo: qué enseñar y si hay que volver a consultar. */
internal data class PollStep<out S>(
    val state: S,
    val keepPolling: Boolean,
)

/**
 * El bucle de sondeo que comparten el seguimiento de pedidos y el de entregas: consulta, emite el resultado y, si pide
 * seguir, espera [pause] y vuelve a consultar. [step] devuelve `null` cuando el resultado ya no vale (se cerró la sesión
 * o cambió la cuenta): el sondeo termina sin emitir ni esperar.
 *
 * No captura excepciones: la cancelación (salir de pantalla, cambiar de flujo) cruza [step] y [pause] y corta el bucle
 * (KT-5). La espera y el intervalo los pone quien llama, para probarlos con tiempo virtual (KT-4).
 */
internal suspend fun <S> FlowCollector<S>.pollWhile(
    pause: suspend () -> Unit,
    step: suspend () -> PollStep<S>?,
) {
    do {
        val next = step() ?: return
        emit(next.state)
        if (next.keepPolling) pause()
    } while (next.keepPolling)
}
