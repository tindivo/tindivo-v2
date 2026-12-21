package com.tindivo.customer.config

/**
 * Entregas sale después del lanzamiento de comida (Jesús, 2026-12-08). Para volver a encenderla basta poner `true`.
 * En `false` esconde la tarjeta del Inicio y la pestaña, y ningún camino crea una solicitud: ni el botón de la portada,
 * ni «Volver a pedir» del seguimiento, ni el destino de la solicitud (que sale de la pila si se llega a él). El
 * seguimiento de una entrega propia, «Mis entregas» y sus avisos siguen existiendo.
 */
internal const val COURIER_IN_LAUNCH = false
