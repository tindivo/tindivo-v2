package com.tindivo.customer.feature

/**
 * Los métodos de pago que esta versión sabe ofrecer, con el valor de `paymentIntent` del contrato. `pending_mixed`
 * existe en el contrato pero la cotización no lo ofrece: no se pinta.
 */
enum class PayMethod(
    val wire: String,
) {
    /** Efectivo al motorizado, en la puerta. */
    Cash("pending_cash"),

    /**
     * «Yape o Plin» sin adelanto (pago único del cliente de confianza): el número se ve cuando el negocio acepta y se le
     * paga a él, con captura opcional, o se le paga al motorizado al llegar.
     */
    Yape("pending_yape"),

    /** Yape o Plin al negocio, apenas confirme. */
    Prepaid("prepaid"),
    ;

    companion object {
        /** `null` para un valor que esta versión no conoce (el contrato avisa de que puede llegar uno nuevo). */
        fun fromWire(value: String?): PayMethod? = entries.firstOrNull { it.wire == value }
    }
}
