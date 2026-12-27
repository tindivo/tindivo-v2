package com.tindivo.customer.feature.orders

/** El título del pedido según su fase, con los textos de la web (`STEPS`, `getStepSub`, `cancelledCopy`). */
internal fun headlineOf(
    phase: OrderPhase,
    status: String,
    payment: PaymentFacts,
    isPickup: Boolean,
): OrderHeadline =
    when (phase) {
        is OrderPhase.Cancelled -> {
            val copy = cancelCopyOf(phase.reason, isPickup, payment)
            OrderHeadline.Cancelled(copy, alreadyPaid = payment.alreadyPaid, mayHavePaid = payment.mayHavePaid)
        }

        OrderPhase.Delivered -> {
            OrderHeadline.Progress(if (isPickup) OrderHero.PickedUp else OrderHero.Delivered)
        }

        OrderPhase.Unknown -> {
            OrderHeadline.Progress(OrderHero.Unknown)
        }

        is OrderPhase.Active -> {
            OrderHeadline.Progress(heroOf(phase.step, status, payment, isPickup))
        }
    }

private fun heroOf(
    step: TrackingStep,
    status: String,
    payment: PaymentFacts,
    isPickup: Boolean,
): OrderHero =
    when (step) {
        TrackingStep.Received -> receivedHeroOf(status, payment)
        TrackingStep.Preparing -> OrderHero.Preparing
        TrackingStep.OnTheWay -> if (isPickup) OrderHero.ReadyForPickup else OrderHero.OnTheWay
        TrackingStep.Delivered -> OrderHero.Delivered
    }

/** El orden de las preguntas es el de `getStepSub` de la web. */
private fun receivedHeroOf(
    status: String,
    payment: PaymentFacts,
): OrderHero =
    when {
        !payment.prepaid && status == "validando" -> OrderHero.CallToConfirm
        !payment.prepaid && status == "confirmed" -> OrderHero.Accepted
        !payment.prepaid -> OrderHero.Received
        status == "pending_acceptance" -> OrderHero.AwaitingAvailability
        status == "validando" && !payment.proofSent -> OrderHero.AwaitingAvailability
        status == "awaiting_payment" -> OrderHero.PayNow
        status == "validando" -> OrderHero.VerifyingProof
        status == "confirmed" -> OrderHero.PaymentVerified
        else -> OrderHero.Received
    }

/**
 * La ventana de cancelación del cliente, tal como la aplica `cancel_customer_order` (0169): quien paga al recibir,
 * en `validando` o `pending_acceptance`; el prepago, solo en `pending_acceptance` (en `validando` ya hay una captura y
 * en `awaiting_payment` el Yape pudo salir). Si un prepago en la ventana ya trae comprobante o pago verificado, no se
 * ofrece el botón con «no se te cobrará»: se cancela por soporte.
 */
internal fun cancelOfferOf(
    status: String,
    payment: PaymentFacts,
): CancelOffer =
    when {
        payment.prepaid && status != "pending_acceptance" -> CancelOffer.None
        payment.prepaid && payment.alreadyPaid -> CancelOffer.ViaSupport
        payment.prepaid -> CancelOffer.Prepaid
        status == "validando" || status == "pending_acceptance" -> CancelOffer.PayOnDelivery
        else -> CancelOffer.None
    }

/**
 * Con `prepay_timeout` el texto depende del comprobante (`paymentProofStatus`): rechazado, «No pudimos validar tu pago»;
 * enviado y sin revisar, «No se pudo revisar tu pago a tiempo». Sin estado (`null` o un valor desconocido) se decide por
 * `proofAttempt`, como antes: con comprobante, el aviso de sin revisar; sin él, «no llegó el pago».
 */
private fun cancelCopyOf(
    reason: String?,
    isPickup: Boolean,
    payment: PaymentFacts,
): CancelCopy =
    when (reason) {
        "customer_cancelled" -> CancelCopy.CustomerCancelled
        "prepay_timeout" -> prepayTimeoutCopyOf(payment)
        "pending_acceptance_timeout" -> CancelCopy.BusinessNoResponse
        "validation_timeout" -> CancelCopy.CouldNotConfirm
        "business_cancelled" -> CancelCopy.BusinessCancelled
        "admin_cancelled" -> CancelCopy.AdminCancelled
        "proof_rejected_final" -> CancelCopy.ProofRejected
        "no_show" -> if (isPickup) CancelCopy.PickupNoShow else CancelCopy.DeliveryNoShow
        else -> CancelCopy.Generic
    }

private fun prepayTimeoutCopyOf(payment: PaymentFacts): CancelCopy =
    when {
        payment.proofStatus == ProofStatus.Rejected -> CancelCopy.PrepayProofRejected
        payment.proofStatus != null || payment.proofSent -> CancelCopy.PrepayProofNotReviewed
        else -> CancelCopy.PrepayTimeout
    }

/**
 * El nombre de pila para el titular «Luis llegó»: la primera palabra del nombre completo del motorizado, o `null` si no
 * hay nombre (entonces el titular es «Tu pedido llegó»).
 */
internal fun driverFirstName(fullName: String?): String? =
    fullName
        ?.trim()
        ?.split(Regex("""\s+"""))
        ?.firstOrNull()
        ?.takeIf { it.isNotEmpty() }

/**
 * «No se te cobró nada» solo es cierto cuando no pudo salir dinero: es efectivo que nadie cobró ([mayHavePaid] en falso)
 * y el motivo es uno de los cuatro en que la web dice «sin costo». En un prepago nunca: el Yape va directo al negocio y
 * Tindivo no sabe si ya se pagó, aunque no haya comprobante.
 */
internal fun CancelCopy.nothingCharged(mayHavePaid: Boolean): Boolean =
    !mayHavePaid &&
        when (this) {
            CancelCopy.CustomerCancelled,
            CancelCopy.CouldNotConfirm,
            CancelCopy.BusinessCancelled,
            CancelCopy.BusinessNoResponse,
            -> true

            else -> false
        }
