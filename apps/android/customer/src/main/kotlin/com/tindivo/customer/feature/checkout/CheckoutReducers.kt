package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.AppError
import com.tindivo.core.network.generated.model.GetCustomerProfile200ResponseData
import com.tindivo.customer.feature.cart.Cart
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

private val BLOCKED = Regex("bloquead", RegexOption.IGNORE_CASE)
private const val FIRST_CLIENT_ERROR = 400
private const val LAST_CLIENT_ERROR = 499
private const val UNPROCESSABLE = 422

/** Los `code` de razón de un pedido rechazado: si llega uno, el texto del servidor ya no decide nada. */
private val ORDER_REASONS =
    setOf(
        ApiErrorCode.AccountBlocked,
        ApiErrorCode.PrepayRequired,
        ApiErrorCode.ItemUnavailable,
        ApiErrorCode.BusinessUnavailable,
        ApiErrorCode.OutOfCoverage,
        ApiErrorCode.CashAmountInvalid,
    )

private fun AppError.reason(): ApiErrorCode? = (this as? AppError.Known)?.code?.takeIf { it in ORDER_REASONS }

/** Lo que el servidor dice al rechazar un pedido, si es un 4xx con texto; un 5xx o un cuerpo ilegible no se enseñan. */
internal fun AppError.clientDetail(): String? =
    when (this) {
        is AppError.Known -> detail?.takeIf { status in FIRST_CLIENT_ERROR..LAST_CLIENT_ERROR }
        else -> null
    }

/** `account_blocked`; el texto («bloquead…») solo es el respaldo de un servidor que aún no manda el código. */
internal fun AppError.isBlockedAccount(): Boolean =
    when (this) {
        is AppError.Known -> code == ApiErrorCode.AccountBlocked || (reason() == null && detail.mentionsBlock())
        is AppError.Unknown -> detail.mentionsBlock()
        else -> false
    }

private fun AppError.Known.legacyPrepay(): Boolean =
    reason() == null && status == UNPROCESSABLE && detail.orEmpty().contains("adelantado", ignoreCase = true)

private fun String?.mentionsBlock(): Boolean = this?.let(BLOCKED::containsMatchIn) == true

/** `prepay_required`; el 422 con «adelantado» de un servidor viejo («Pago adelantado requerido…») es el respaldo. */
internal fun AppError.isPrepayRequired(): Boolean =
    this is AppError.Known && (code == ApiErrorCode.PrepayRequired || legacyPrepay())

/** El aviso de un rechazo: por el `code` si lo conocemos; si no, el texto del servidor, o el genérico. */
private fun AppError.rejectionMessage(): CheckoutMessage =
    when (reason()) {
        ApiErrorCode.PrepayRequired -> CheckoutMessage.PrepayRequired
        ApiErrorCode.ItemUnavailable -> CheckoutMessage.ItemUnavailable
        ApiErrorCode.BusinessUnavailable -> CheckoutMessage.BusinessUnavailable
        ApiErrorCode.OutOfCoverage -> CheckoutMessage.OutOfCoverage
        ApiErrorCode.CashAmountInvalid -> CheckoutMessage.CashAmountInvalid
        else -> clientDetail()?.let(CheckoutMessage::Server) ?: CheckoutMessage.Generic
    }

/** El estado tras un rechazo del servidor al crear el pedido (la bolsa y la clave no se tocan aquí). */
internal fun CheckoutUiState.withRejection(error: AppError): CheckoutUiState {
    val base = copy(sending = false)
    return when {
        error.isBlockedAccount() -> {
            // Con el `code` la vista ya lo explica con sus textos; el del servidor solo acompaña al respaldo por texto.
            val detail = error.clientDetail().takeIf { error.reason() == null }
            base.copy(phase = CheckoutPhase.Blocked, blockedDetail = detail)
        }

        error is AppError.Network -> {
            base.copy(message = CheckoutMessage.Offline)
        }

        error.isPrepayRequired() -> {
            val prepaid = quote?.options?.firstOrNull { it.method == PayMethod.Prepaid && it.available }
            base.copy(
                pay = prepaid?.method,
                cash = CashChoice.None,
                message = error.rejectionMessage(),
            )
        }

        else -> {
            base.copy(message = error.rejectionMessage())
        }
    }
}

/** El estado tras leer perfil, direcciones y negocio: bloqueado si el servidor lo dice; si no, listo para cotizar. */
internal fun CheckoutUiState.withLoaded(
    data: CheckoutData,
    cart: Cart,
    now: Instant = Instant.now(),
): CheckoutUiState {
    val business = data.business
    val acceptsDelivery = business?.acceptsWebDelivery ?: true
    val acceptsPickup = business?.acceptsWebPickup ?: false
    return copy(
        phase = if (data.profile.blocked) CheckoutPhase.Blocked else CheckoutPhase.Form,
        businessName = business?.name ?: cart.businessName,
        businessAddress = business?.address?.takeIf { it.isNotBlank() },
        closesAt = closingLabel(data.schedule, now, data.openingConfirmed),
        etaMin = business?.estimatedEtaMin,
        etaMax = business?.estimatedEtaMax,
        acceptsDelivery = acceptsDelivery,
        acceptsPickup = acceptsPickup,
        method = if (!acceptsDelivery && acceptsPickup) DeliveryChoice.Pickup else DeliveryChoice.Delivery,
        addresses = data.addresses,
        selectedAddressId = data.addresses.preferred()?.id,
        name = data.profile.fullName.take(MAX_NAME_LENGTH),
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
