package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.AppError
import com.tindivo.core.network.generated.model.GetCustomerProfile200ResponseData
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.feature.cart.Cart
import java.math.BigDecimal
import java.time.Instant

/** Espera entre un cambio y la cotización siguiente. Se inyecta para probar sin esperar de verdad (KT-4). */
fun interface QuoteDebounce {
    suspend fun await()
}

/** Lo que dejó una cotización. */
sealed interface QuoteOutcome {
    data class Ok(
        val view: QuoteView,
    ) : QuoteOutcome

    data object Failed : QuoteOutcome

    /** Llegó, pero un importe no tiene la forma del contrato: no se enseña ni se deja confirmar. */
    data object Invalid : QuoteOutcome
}

internal fun Cart.toBagLines(): List<BagLineUi> =
    lines.map { line ->
        BagLineUi(
            name = line.name,
            quantity = line.quantity,
            options = line.modifiers.map { "${it.groupName}: ${it.optionName}" },
            note = line.note,
        )
    }

/** Aplica una cotización: guarda los importes y concilia el pago con lo que ahora se permite (D-50). */
internal fun CheckoutUiState.withQuote(
    outcome: QuoteOutcome,
    lastIntent: String?,
): CheckoutUiState =
    when (outcome) {
        is QuoteOutcome.Ok -> {
            // En recojo solo hay prepago (CUS-CHK-006): aunque la cotización traiga otra cosa, no se ofrece.
            val view =
                if (isPickup) {
                    outcome.view.copy(
                        options = outcome.view.options.filter { it.method == PayMethod.Prepaid },
                        cash = null,
                    )
                } else {
                    outcome.view
                }
            val pay = reconcilePayMethod(pay, lastIntent, view.options)
            copy(
                quote = view,
                quoteStatus = QuoteStatus.Ready,
                pay = pay,
                cash = if (pay == PayMethod.Cash) cash else CashChoice.None,
            )
        }

        QuoteOutcome.Failed -> {
            copy(quote = null, quoteStatus = QuoteStatus.Failed, message = CheckoutMessage.QuoteFailed)
        }

        QuoteOutcome.Invalid -> {
            copy(quote = null, quoteStatus = QuoteStatus.Invalid, message = CheckoutMessage.QuoteFailed)
        }
    }

/**
 * Si ya había cómo pagar ([before]) y con la cotización nueva queda otro, lo dice con [notice], el mismo que al confirmar: no
 * se cambia en silencio. El que se propone por primera vez no avisa, y si no queda ninguno lo dice el botón.
 */
internal fun CheckoutUiState.warningIfPayChanged(
    before: PayMethod?,
    notice: CheckoutMessage,
): CheckoutUiState = if (before == null || pay == null || pay == before) this else copy(message = notice)

/**
 * Con la cotización de ahora ya aplicada: qué cambió desde lo que se enseñó ([before], con su total [shown]) y obliga a
 * revisar antes de enviar, o `null` si es lo mismo. Sin [sameBag], lo que se enseñó era de otra bolsa: el total puede
 * coincidir y los platos no (C1C-001).
 */
internal fun CheckoutUiState.mustReview(
    before: CheckoutUiState,
    shown: BigDecimal?,
    total: BigDecimal,
    sameBag: Boolean,
): CheckoutMessage? =
    when {
        shown != null && !sameBag -> CheckoutMessage.OptionsChanged
        shown == null || total.compareTo(shown) != 0 -> CheckoutMessage.TotalChanged(total)
        pay != before.pay || !copy(sending = false).cta.canConfirm -> CheckoutMessage.OptionsChanged
        else -> null
    }

private val BLOCKED = Regex("bloquead", RegexOption.IGNORE_CASE)
private const val FIRST_CLIENT_ERROR = 400
private const val LAST_CLIENT_ERROR = 499
private const val UNPROCESSABLE = 422

/** Las razones estables (`reason` del error) de un pedido rechazado; una que esta versión no conoce no decide nada. */
private enum class Reason(
    val wire: String,
) {
    AccountBlocked("account_blocked"),
    PrepayRequired("prepay_required"),
    ItemUnavailable("item_unavailable"),
    BusinessUnavailable("business_unavailable"),
    OutOfCoverage("out_of_coverage"),
    CashAmountInvalid("cash_amount_invalid"),
    PaymentBlocked("payment_blocked"),
    TotalChanged("total_changed"),
}

/** ¿[wire] es una de las razones que conocemos? Con cualquiera de ellas el servidor ya decidió no crear el pedido. */
internal fun isRejectionReason(wire: String?): Boolean = Reason.entries.any { it.wire == wire }

/**
 * Solo un error de un `code` conocido y pertinente (el de un rechazo de pedido) puede decidir por su `reason` o por el
 * respaldo de texto. Un `code` desconocido ([AppError.Unknown]) o ajeno al rechazo no decide nada: muestra su
 * `detail` si es un 4xx (o el genérico si es `Unknown`, CLI-2).
 */
private val REJECTION_CODES = setOf(ApiErrorCode.ValidationError, ApiErrorCode.Forbidden, ApiErrorCode.Conflict)

private fun AppError.rejection(): AppError.Known? = (this as? AppError.Known)?.takeIf { it.code in REJECTION_CODES }

private fun AppError.reason(): Reason? {
    val wire = rejection()?.reason
    return Reason.entries.firstOrNull { it.wire == wire }
}

/** Lo que el servidor dice al rechazar un pedido, si es un 4xx con texto; un 5xx o un cuerpo ilegible no se enseñan. */
internal fun AppError.clientDetail(): String? =
    when (this) {
        is AppError.Known -> detail?.takeIf { status in FIRST_CLIENT_ERROR..LAST_CLIENT_ERROR }
        else -> null
    }

/** Por `reason: account_blocked`; el texto («bloquead…») solo es el respaldo de un servidor que aún no la manda. */
internal fun AppError.isBlockedAccount(): Boolean {
    val known = rejection() ?: return false
    return when (reason()) {
        Reason.AccountBlocked -> true
        null -> known.detail.mentionsBlock()
        else -> false
    }
}

/**
 * El pedido que bloquea si el rechazo es `reason: payment_blocked` con su `blockingShortId` (PB-1, 0304). Sin el
 * `short_id` no hay qué mostrar: cae en el aviso de siempre (el `detail` del 409).
 */
internal fun AppError.paymentBlockShortId(): String? =
    rejection()?.takeIf { reason() == Reason.PaymentBlocked }?.blockingShortId

private fun String?.mentionsBlock(): Boolean = this?.let(BLOCKED::containsMatchIn) == true

private fun AppError.Known.mentionsAdvanceOn422(): Boolean =
    status == UNPROCESSABLE && detail.orEmpty().contains("adelantado", ignoreCase = true)

/** Por `reason: prepay_required`; el 422 con «adelantado» de un servidor viejo es el respaldo. */
internal fun AppError.isPrepayRequired(): Boolean =
    when (reason()) {
        Reason.PrepayRequired -> true
        null -> rejection()?.mentionsAdvanceOn422() == true
        else -> false
    }

/** El total ya no es el que se confirmó y no se creó nada (CUS-CHK-030). El aviso va con el total de la cotización nueva. */
internal fun AppError.isTotalChanged(): Boolean = reason() == Reason.TotalChanged

/** Rechazos que un cambio de precio puede causar: aunque no traigan texto, lo que se enseña ya no vale. */
private val PRICE_REASONS = setOf(Reason.TotalChanged, Reason.PrepayRequired, Reason.CashAmountInvalid)

/** El servidor contestó que no a este pedido: antes de volver a confirmar hay que cotizar otra vez. */
internal fun AppError.needsNewQuote(): Boolean = clientDetail() != null || reason() in PRICE_REASONS

/** El aviso de un rechazo: por la razón si la conocemos; si no, el texto del servidor, o el genérico. */
private fun AppError.rejectionMessage(): CheckoutMessage =
    when (reason()) {
        Reason.PrepayRequired -> CheckoutMessage.PrepayRequired
        Reason.ItemUnavailable -> CheckoutMessage.ItemUnavailable
        Reason.BusinessUnavailable -> CheckoutMessage.BusinessUnavailable
        Reason.OutOfCoverage -> CheckoutMessage.OutOfCoverage
        Reason.CashAmountInvalid -> CheckoutMessage.CashAmountInvalid
        else -> clientDetail()?.let(CheckoutMessage::Server) ?: CheckoutMessage.Generic
    }

/** El estado tras un rechazo del servidor al crear el pedido (la bolsa y la clave no se tocan aquí). */
internal fun CheckoutUiState.withRejection(error: AppError): CheckoutUiState {
    // El bloqueo de un rechazo anterior no explica este.
    val base =
        copy(
            sending = false,
            blockedShortId = null,
            blockedOrderId = null,
            blockingOrder = null,
            blockedDetail = null,
        )
    val paymentBlock = error.paymentBlockShortId()
    return when {
        paymentBlock != null -> {
            // PB-1: el servidor decide el bloqueo; la vista lo explica con sus textos y el pedido a resolver.
            base.copy(
                phase = CheckoutPhase.Blocked,
                blockedShortId = paymentBlock,
                blockedOrderId = error.rejection()?.blockingOrderId?.toString(),
            )
        }

        error.isBlockedAccount() -> {
            // Con la `reason` la vista ya lo explica con sus textos; el del servidor solo acompaña al respaldo por texto.
            val detail = error.clientDetail().takeIf { error.reason() == null }
            base.copy(phase = CheckoutPhase.Blocked, blockedDetail = detail)
        }

        error is AppError.Network -> {
            base.copy(message = CheckoutMessage.Offline)
        }

        error.isTotalChanged() -> {
            base.copy(message = null)
        }

        error.isPrepayRequired() -> {
            val prepaid = quote?.options?.firstOrNull { it.method == PayMethod.Prepaid && it.available }
            base.copy(
                pay = prepaid?.method,
                cash = CashChoice.None,
                // Ya no consta como de confianza: desde aquí se le trata como a cualquiera (CA-CHK-19).
                previousPurchase = false,
                message = error.rejectionMessage(),
            )
        }

        else -> {
            base.copy(message = error.rejectionMessage())
        }
    }
}

/**
 * El estado tras leer perfil, direcciones y negocio: bloqueado si el servidor lo dice; si no, listo para cotizar. Lo que la
 * persona ya había elegido (el nombre, y la dirección si todavía existe) se queda: recargar por otro negocio no lo cambia.
 */
internal fun CheckoutUiState.withLoaded(
    data: CheckoutData,
    cart: Cart,
    now: Instant,
): CheckoutUiState {
    val business = data.business
    val acceptsDelivery = business?.acceptsWebDelivery ?: true
    val acceptsPickup = business?.acceptsWebPickup ?: false
    return copy(
        phase = if (data.profile.blocked) CheckoutPhase.Blocked else CheckoutPhase.Form,
        // Aquí el bloqueo es el del perfil: lo que explicaba un rechazo anterior ya no vale.
        blockedShortId = null,
        blockedOrderId = null,
        blockingOrder = null,
        blockedDetail = null,
        businessName = business?.name ?: cart.businessName,
        businessAddress = business?.address?.takeIf { it.isNotBlank() },
        closesAt = closingLabel(data.schedule, now, data.openingConfirmed),
        etaMin = business?.estimatedEtaMin,
        etaMax = business?.estimatedEtaMax,
        acceptsDelivery = acceptsDelivery,
        acceptsPickup = acceptsPickup,
        method = if (!acceptsDelivery && acceptsPickup) DeliveryChoice.Pickup else DeliveryChoice.Delivery,
        addresses = data.addresses,
        selectedAddressId =
            (data.addresses.firstOrNull { it.id == selectedAddressId } ?: data.addresses.preferred())
                ?.id,
        name = name.ifBlank { data.profile.fullName.take(MAX_NAME_LENGTH) },
        phone = data.profile.phone,
        phoneVerified = data.profile.phoneVerified && data.profile.phone != null,
        previousPurchase = data.previousPurchase,
        lines = cart.toBagLines(),
        message = null,
    )
}

/**
 * Las direcciones leídas de nuevo después de usar la hoja. Queda elegida [select] (la recién creada) si está en la
 * lista; si no, la que ya estaba elegida si sigue existiendo; si no, la predeterminada.
 */
internal fun CheckoutUiState.withAddresses(
    fresh: List<AddressUi>,
    select: String?,
): CheckoutUiState {
    fun present(id: String?) = id?.takeIf { wanted -> fresh.any { it.id == wanted } }
    return copy(
        addresses = fresh,
        selectedAddressId = present(select) ?: present(selectedAddressId) ?: fresh.preferred()?.id,
        message = null,
    )
}

/** Tras una carga completa: si la dirección [prefer] (la recién creada) llegó en la lista, queda elegida. */
internal fun CheckoutUiState.preferring(prefer: String?): CheckoutUiState =
    if (prefer == null) this else withAddresses(addresses, prefer)

/** El perfil leído de nuevo después de verificar el celular: solo cambia el teléfono; el nombre escrito se queda. */
internal fun CheckoutUiState.withPhoneFrom(profile: GetCustomerProfile200ResponseData): CheckoutUiState =
    copy(phone = profile.phone, phoneVerified = profile.phoneVerified && profile.phone != null)
