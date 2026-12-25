package com.tindivo.customer.feature.reviews

import java.util.concurrent.atomic.AtomicBoolean
import javax.inject.Inject
import javax.inject.Singleton

/**
 * La compuerta común de la pregunta emergente: UNA por sesión, que es la vida del proceso de la app. Hay un
 * `ReviewViewModel` por pantalla (Inicio, Pedidos, detalle); el primero que la muestra la reclama con [tryClaim] y
 * ningún otro la vuelve a mostrar en este proceso, sea el pedido que sea ni la pestaña en la que esté la persona.
 * [release] la devuelve solo si la pregunta se retiró sin que la persona hiciera nada, también al cambiar la cuenta. Una
 * pregunta ya contestada o cerrada no se devuelve nunca, entre quien entre después (C2-006).
 */
@Singleton
internal class ReviewPromptMemory
    @Inject
    constructor() {
        private val claimed = AtomicBoolean(false)

        /** `true` solo para quien la reclama primero. */
        fun tryClaim(): Boolean = claimed.compareAndSet(false, true)

        fun release() {
            claimed.set(false)
        }
    }
