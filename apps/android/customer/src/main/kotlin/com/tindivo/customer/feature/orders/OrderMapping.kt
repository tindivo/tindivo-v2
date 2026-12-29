package com.tindivo.customer.feature.orders

import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseData
import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseDataItemsInner
import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseDataItemsInnerModifiersInner
import com.tindivo.core.network.generated.model.ListCustomerOrders200ResponseData
import com.tindivo.core.network.generated.model.ListCustomerOrders200ResponseDataItemsInner
import com.tindivo.customer.feature.PayMethod
import java.time.Instant

// Falla cerrado: si un importe no tiene la forma del contrato o una fecha no se lee, el mapeo devuelve `null` y la
// pantalla entera queda en error. Se validan todos los importes y fechas que trae la respuesta, también los que no se
// muestran: una respuesta con un campo ilegible no es de fiar en ninguno. Nunca se enseña un importe a medias ni se
// suma nada en el cliente.

private const val PICKUP = "pickup"
private const val PENDING_CASH = "pending_cash"
private const val PREPAID = "prepaid"
private const val PENDING_YAPE = "pending_yape"

/** Los estados en que el servidor ya aceptó el pedido (`ACCEPTED`): ahí puede ofrecerse la captura opcional. */
private val OPTIONAL_PROOF_STATUSES =
    setOf("confirmed", "preparing", "waiting_driver", "heading_to_restaurant", "waiting_at_restaurant", "picked_up")
private const val ITEM_SEPARATOR = " · "
private const val PROOF_REJECTED_FINAL = "proof_rejected_final"

/** Todos los elementos mapeados, o `null` si alguno no se pudo leer. */
private fun <T, R : Any> List<T>.mapAllOrNull(transform: (T) -> R?): List<R>? {
    val result = ArrayList<R>(size)
    for (element in this) result.add(transform(element) ?: return null)
    return result
}

/**
 * `true` si cada valor presente se puede leer con [read] (`apiMoneyTextOrNull` para importes, `apiInstantOrNull` para
 * fechas). Uno ausente no cuenta como ilegible.
 */
private fun allReadable(
    values: List<String?>,
    read: (String) -> Any?,
): Boolean = values.all { it == null || read(it) != null }

/** Una página del historial; `null` si alguna tarjeta no se pudo leer (la pantalla entera queda en error). */
internal fun ListCustomerOrders200ResponseData.toPageUi(now: Instant): OrdersPageUi? {
    val cards = items.mapAllOrNull { it.toCardUi(now) } ?: return null
    return OrdersPageUi(items = cards, nextCursor = nextCursor)
}

private fun ListCustomerOrders200ResponseDataItemsInner.toCardUi(now: Instant): OrderCardUi? {
    val created = apiInstantOrNull(createdAt) ?: return null
    val totalText = apiMoneyTextOrNull(total) ?: return null
    val moneyOk = allReadable(items.map { it.lineTotal } + listOf(amount, deliveryFee), ::apiMoneyTextOrNull)
    if (!moneyOk || !allReadable(listOf(deliveredAt), ::apiInstantOrNull)) return null
    return OrderCardUi(
        id = id,
        shortId = shortId,
        businessName = businessName,
        phase = orderPhaseOf(status, cancelReason),
        isPickup = deliveryMethod == PICKUP,
        itemsSummary = items.joinToString(ITEM_SEPARATOR) { "${it.quantity}× ${it.name}" },
        createdAt = relativeDate(created, now),
        total = totalText,
        businessId = businessId,
        reorderable = orderPhaseOf(status, cancelReason) == OrderPhase.Delivered,
        paymentCase = cancelReason == PROOF_REJECTED_FINAL,
        awaitingPayment = paymentIntent == PREPAID && status == "awaiting_payment",
    )
}

/**
 * El detalle de un pedido; `null` si algún importe o alguna fecha no se pudo leer. [anchorNanos] es el reloj monótono de
 * ANTES de enviar la consulta (no el de ahora): el plazo de `currentWait` no gana el tiempo que tardó la respuesta.
 */
internal fun GetCustomerOrder200ResponseData.toDetailUi(anchorNanos: Long): OrderDetailUi? {
    val feeText = apiMoneyTextOrNull(deliveryFee) ?: return null
    val totalText = apiMoneyTextOrNull(total) ?: return null
    val lineUis = items.mapAllOrNull { it.toLineUi() } ?: return null
    val moneyOk = allReadable(listOf(amount, paysWith, changeToGive), ::apiMoneyTextOrNull)
    val dates =
        listOf(
            createdAt,
            deliveredAt,
            estimatedReadyAt,
            arrivedAtCustomerAt,
            paymentVerifiedAt,
            pendingAcceptanceAt,
            validatingAt,
        )
    if (!moneyOk || !allReadable(dates, ::apiInstantOrNull)) return null
    val phase = orderPhaseOf(status, cancelReason)
    val pickup = deliveryMethod == PICKUP
    val payment =
        PaymentFacts(
            prepaid = paymentIntent == PREPAID,
            proofSent = proofAttempt >= 1,
            verified = paymentVerifiedAt != null,
            proofStatus = ProofStatus.fromApi(paymentProofStatus),
            singlePay = paymentIntent == PENDING_YAPE && !pickup,
            cash = paymentIntent == PENDING_CASH,
        )
    return OrderDetailUi(
        id = id,
        shortId = shortId,
        businessName = businessName,
        phase = phase,
        headline = headlineOf(phase, status, payment, pickup),
        status = status,
        isPickup = pickup,
        lines = lineUis,
        deliveryFee = feeText,
        total = totalText,
        totalPaid = payment.digital && payment.verified,
        cash = cashPaymentOf(),
        address = if (pickup) null else deliveryAddress,
        reference = if (pickup) null else deliveryReference,
        customerNotes = customerNotes,
        driver = if (pickup) null else driverOf(phase),
        appealViaSupport = cancelReason == PROOF_REJECTED_FINAL,
        awaitingPrepayment = payment.prepaid && status == "awaiting_payment",
        proofAttempts = proofAttempt,
        offersOptionalProof = paymentIntent == PENDING_YAPE && !pickup && status in OPTIONAL_PROOF_STATUSES,
        cancel = cancelOfferOf(status, payment),
        waitingForBusiness = status == "pending_acceptance",
        etaStage = etaStageOf(status),
        estimatedReadyAt = estimatedReadyAt?.let(::apiInstantOrNull),
        travel = travelMinutes?.let { TravelRange(it.min, it.max) },
        currentWait = currentWait?.toWait(anchorNanos),
        prepaid = payment.prepaid,
        proofSent = payment.proofSent,
        payMethod = PayMethod.fromWire(paymentIntent),
        subtotal = apiMoneyTextOrNull(amount),
    )
}

private fun GetCustomerOrder200ResponseDataItemsInner.toLineUi(): OrderLineUi? {
    val lineText = apiMoneyTextOrNull(lineTotal)
    val optionUis = modifiers.mapAllOrNull { it.toOptionUi() }
    if (lineText == null || optionUis == null) return null
    return OrderLineUi(quantity = quantity, name = name, note = note, lineTotal = lineText, options = optionUis)
}

private fun GetCustomerOrder200ResponseDataItemsInnerModifiersInner.toOptionUi(): OrderOptionUi? {
    val priceText = apiMoneyTextOrNull(price) ?: return null
    return OrderOptionUi(group = group, name = name, extra = if (apiMoneyIsPositive(price)) "+$priceText" else null)
}

/** «Pagas con» y el vuelto, solo para efectivo pendiente con un importe con el que paga. */
private fun GetCustomerOrder200ResponseData.cashPaymentOf(): CashPaymentUi? {
    val paysWithText = paysWith?.let(::apiMoneyTextOrNull)
    if (paymentIntent != PENDING_CASH || paysWithText == null) return null
    val changeText = changeToGive?.takeIf(::apiMoneyIsPositive)?.let(::apiMoneyTextOrNull)
    val change = if (changeText == null) CashChange.Exact else CashChange.Amount(changeText)
    return CashPaymentUi(paysWith = paysWithText, change = change)
}

/**
 * El motorizado es un dato personal: su nombre completo solo cuando ya va en camino, ya entregó o llegó a la puerta, y
 * ningún dato de contacto: el teléfono que pudiera traer la respuesta no se lee (CUS-TRK-021).
 */
private fun GetCustomerOrder200ResponseData.driverOf(phase: OrderPhase): DriverUi? {
    val driver = driver ?: return null
    val onTheWay = phase is OrderPhase.Active && phase.step == TrackingStep.OnTheWay
    val atDoor = arrivedAtCustomerAt != null && phase !is OrderPhase.Delivered
    val nameVisible = onTheWay || phase is OrderPhase.Delivered || arrivedAtCustomerAt != null
    return if (nameVisible) DriverUi(name = driver.name, atDoor = atDoor) else null
}
