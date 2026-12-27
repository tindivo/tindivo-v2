package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.generated.model.QuoteCheckout200ResponseDataPaymentOptionsInner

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

/** Una opción de `payment.options` de la cotización, ya leída. */
data class PayOption(
    val method: PayMethod,
    val available: Boolean,
    /** Texto del contrato (`prepay_required`, `exceeds_threshold`…); `null` si está disponible. */
    val unavailableReason: String?,
)

/**
 * Las opciones de la cotización que esta versión sabe pintar, en el orden del servidor. Una opción con un `intent`
 * desconocido se descarta: ofrecerla sería mandar un valor que la app no sabe explicar.
 */
fun readPayOptions(options: List<QuoteCheckout200ResponseDataPaymentOptionsInner>): List<PayOption> =
    options.mapNotNull { option ->
        PayMethod.fromWire(option.intent)?.let {
            PayOption(it, option.available, if (option.available) null else option.unavailableReason)
        }
    }

/**
 * El método que se propone (D-50; única regla, Jesús, 2026-12-26): el del último pedido, si la cotización de ahora lo
 * permite; si solo hay uno disponible, ese; si no, ninguno y la persona elige. Nunca propone algo que la cotización no
 * deja usar: si el cliente ya no puede pagar contra entrega, no se le pone. Es solo el método: con cuánto se paga en
 * efectivo ([CashChoice]) lo elige siempre la persona.
 *
 * @param lastIntent `paymentIntent` del pedido más reciente de `GET /customer/orders`, o `null` si no hay.
 */
fun defaultPayMethod(
    lastIntent: String?,
    options: List<PayOption>,
): PayMethod? {
    val available = options.filter { it.available }.map { it.method }
    val last = PayMethod.fromWire(lastIntent)
    return when {
        last != null && last in available -> last
        available.size == 1 -> available.single()
        else -> null
    }
}

/**
 * Lo elegido tras una cotización nueva: se conserva si sigue disponible; si no, vuelve al valor por defecto. Así una
 * cotización que deja de permitir el efectivo (el total pasó del umbral) no deja la elección vieja puesta.
 */
fun reconcilePayMethod(
    chosen: PayMethod?,
    lastIntent: String?,
    options: List<PayOption>,
): PayMethod? =
    if (chosen != null && options.any { it.method == chosen && it.available }) {
        chosen
    } else {
        defaultPayMethod(lastIntent, options)
    }

/** Una fila de «¿Cómo pagas?» (CUS-CHK-024): un método, si se puede elegir y, si no, el motivo del servidor. */
data class PayRow(
    val method: PayMethod,
    val available: Boolean,
    val unavailableReason: String?,
    /** Lo que elige un toque en la fila. */
    val selects: PayMethod = method,
)

/**
 * Las filas de «¿Cómo pagas?», como máximo dos y sin grupos: primero efectivo, si la cotización lo trae (disponible o
 * no, tal cual), y después la fila digital «Yape o Plin». Esa fila es `Prepaid` si es lo elegido y se puede, si no
 * `Yape` si se puede, si no `Prepaid` si se puede; y si ninguna se puede, la de `Yape` (o `Prepaid`) apagada con su
 * motivo. La app no decide quién paga cómo: solo escoge cuál de las opciones del servidor pinta en esa fila.
 *
 * Lo que pinta y lo que elige un toque no siempre coinciden: tocar la fila digital elige `Yape` si el servidor lo
 * ofrece disponible y, si no, `Prepaid` (plan 2026-12-08-ux-pedido, T4). Así un `Prepaid` puesto por el último
 * pedido o por «Cambiar a pago por adelantado» se ve tal cual, pero no deja la fila atascada en el prepago.
 */
fun payRows(
    options: List<PayOption>,
    chosen: PayMethod?,
): List<PayRow> {
    fun find(method: PayMethod) = options.firstOrNull { it.method == method }

    val cash = find(PayMethod.Cash)
    val yape = find(PayMethod.Yape)
    val prepaid = find(PayMethod.Prepaid)
    val digital =
        when {
            chosen == PayMethod.Prepaid && prepaid?.available == true -> prepaid
            yape?.available == true -> yape
            prepaid?.available == true -> prepaid
            else -> yape ?: prepaid
        }
    val digitalSelects = if (yape?.available == true) PayMethod.Yape else digital?.method
    return listOfNotNull(
        cash?.let { PayRow(it.method, it.available, it.unavailableReason) },
        digital?.let { PayRow(it.method, it.available, it.unavailableReason, digitalSelects ?: it.method) },
    )
}
