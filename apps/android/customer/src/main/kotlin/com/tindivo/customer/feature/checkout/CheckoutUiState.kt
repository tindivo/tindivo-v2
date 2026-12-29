package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.PayMethod
import java.math.BigDecimal

enum class CheckoutPhase {
    Loading,
    SignInRequired,
    LoadFailed,

    /** La cuenta aún no tiene perfil: falta el nombre antes de poder pedir. */
    ProfileRequired,
    Form,
    Blocked,
    Reconcile,

    /** El pedido ya existe y se abre su seguimiento. */
    Opening,
    EmptyBag,
}

enum class QuoteStatus { Loading, Ready, Failed, Invalid }

/** Un aviso para la barra fija. Los textos viven en `strings.xml`; aquí solo qué pasó. */
sealed interface CheckoutMessage {
    /** Respaldo para un `code` que esta versión no conoce (un servidor viejo): el `detail` del Problem. */
    data class Server(
        val detail: String,
    ) : CheckoutMessage

    data object Generic : CheckoutMessage

    data object Offline : CheckoutMessage

    data object QuoteFailed : CheckoutMessage

    data object StillProcessing : CheckoutMessage

    /** `prepay_required`: el servidor exige pagar por adelantado. */
    data object PrepayRequired : CheckoutMessage

    /** `item_unavailable`: un plato u opción de la bolsa ya no se puede pedir. */
    data object ItemUnavailable : CheckoutMessage

    /** `business_unavailable`: el negocio no está recibiendo pedidos. */
    data object BusinessUnavailable : CheckoutMessage

    /** `out_of_coverage`: la dirección quedó fuera de la zona de reparto. */
    data object OutOfCoverage : CheckoutMessage

    /** `cash_amount_invalid`: el monto con que paga no cubre, pasa del billete máximo o del vuelto disponible. */
    data object CashAmountInvalid : CheckoutMessage

    /** El total de la cotización de ahora no es el que se enseñó: no se creó nada. */
    data class TotalChanged(
        val total: BigDecimal,
    ) : CheckoutMessage

    /** La cotización de ahora cambió lo que se podía elegir (pago o efectivo): no se creó nada. */
    data object OptionsChanged : CheckoutMessage
}

/** Una línea de la bolsa, para enseñarla. El importe sale de la cotización, no de los precios de la carta. */
data class BagLineUi(
    val name: String,
    val quantity: Int,
    val options: List<String>,
    val note: String?,
)

/**
 * El pedido que bloquea. El detalle se abre con el `id`: si el 409 trae `blockingOrderId`, es ese; si solo trae su
 * `blockingShortId` (un servidor anterior), se busca en los pedidos de la cuenta.
 */
sealed interface BlockingOrder {
    data object Searching : BlockingOrder

    data class Found(
        val orderId: String,
    ) : BlockingOrder

    /** No apareció o no se pudo leer: se abre «Mis pedidos». */
    data object NotFound : BlockingOrder
}

data class CheckoutUiState(
    val phase: CheckoutPhase = CheckoutPhase.Loading,
    val businessName: String = "",
    /** Dirección del local y hora de cierre de hoy, si la carta los trae: para el recojo. */
    val businessAddress: String? = null,
    val closesAt: String? = null,
    val etaMin: Int? = null,
    val etaMax: Int? = null,
    val acceptsDelivery: Boolean = true,
    val acceptsPickup: Boolean = false,
    val method: DeliveryChoice = DeliveryChoice.Delivery,
    val addresses: List<AddressUi> = emptyList(),
    val selectedAddressId: String? = null,
    val name: String = "",
    val phone: String? = null,
    val phoneVerified: Boolean = false,
    /**
     * Compra previa (`GET /customer/payment-options` con `reason = "trusted"`): puede pagar al recibir sin ubicación.
     * Si la lectura falla es `false` (el lado seguro: se muestra la hoja de GPS).
     */
    val previousPurchase: Boolean = false,
    val note: String = "",
    val lines: List<BagLineUi> = emptyList(),
    val pay: PayMethod? = null,
    val cash: CashChoice = CashChoice.None,
    val quote: QuoteView? = null,
    val quoteStatus: QuoteStatus = QuoteStatus.Loading,
    val sending: Boolean = false,
    /** Mientras `sending`, se está esperando la lectura de la ubicación (solo en pedidos que la leen). */
    val locating: Boolean = false,
    val message: CheckoutMessage? = null,
    val blockedDetail: String? = null,
    /** PB-1: el pedido cuyo pago rechazado sin resolver bloquea pedir otro; con él la vista explica ese caso. */
    val blockedShortId: String? = null,
    /** El `id` de ese pedido, si el servidor lo mandó: con él se abre sin buscarlo. */
    val blockedOrderId: String? = null,
    /** Lo que dio «Ver el pedido #…»; `null` si no se pidió, o si la pantalla ya fue. */
    val blockingOrder: BlockingOrder? = null,
    /** Ya abrió «Mis pedidos» desde la vista de reconciliación: recién entonces puede decir «Ya revisé». */
    val reconcileSeen: Boolean = false,
    /** En `Reconcile`: consta que el pedido anterior llegó y sigue en curso. Si es `false`, no se sabe. */
    val earlierOrderArrived: Boolean = false,
    val createdOrderId: String? = null,
    /**
     * El total REAL del pedido, el de la respuesta, si nació con uno distinto del que la persona confirmó: un servidor sin la
     * migración `0316` ignora `expectedTotal` (C1C-002). El pedido se abre igual y su pantalla avisa de la diferencia
     * (`TotalChangedNotice`). `null` si nació con el confirmado.
     */
    val bornWithTotal: BigDecimal? = null,
    /** La hoja abierta encima del checkout, o ninguna. */
    val sheet: CheckoutSheet? = null,
) {
    val selectedAddress: AddressUi? get() = addresses.firstOrNull { it.id == selectedAddressId }
    val isPickup: Boolean get() = method == DeliveryChoice.Pickup

    /**
     * En `Reconcile`, ya se puede «Ya revisé, hacer este pedido»: desde el principio si consta que el anterior llegó
     * (Jesús, 2026-12-27) y, si no se sabe, solo después de abrir «Mis pedidos».
     */
    val canOrderAnother: Boolean
        get() = phase == CheckoutPhase.Reconcile && !sending && (earlierOrderArrived || reconcileSeen)
    val cta: Cta get() = ctaOf(this)

    /**
     * Se puede confirmar, o solo falta que vuelva la cotización que se está rehaciendo. Es para lo que acompaña al botón:
     * así no se quita y se pone con cada cambio de dirección.
     */
    val canConfirmOnceQuoted: Boolean
        get() {
            val requoting = quoteStatus == QuoteStatus.Loading && quote != null
            return ctaOf(if (requoting) copy(quoteStatus = QuoteStatus.Ready) else this).canConfirm
        }

    /**
     * El nombre, el celular, la nota y las direcciones son datos personales: no salen en un log. De las direcciones y
     * las líneas de la bolsa (que llevan notas escritas) solo sale cuántas hay.
     */
    override fun toString(): String =
        "CheckoutUiState(phase=$phase, businessName=$businessName, etaMin=$etaMin, etaMax=$etaMax, " +
            "acceptsDelivery=$acceptsDelivery, acceptsPickup=$acceptsPickup, method=$method, " +
            "addresses=${addresses.size}, selectedAddressId=$selectedAddressId, name=***, " +
            "phone=${if (phone == null) "null" else "***"}, phoneVerified=$phoneVerified, " +
            "previousPurchase=$previousPurchase, note=***, " +
            "lines=${lines.size}, pay=$pay, cash=$cash, quote=$quote, quoteStatus=$quoteStatus, sending=$sending, " +
            "locating=$locating, " +
            "message=$message, blockedDetail=$blockedDetail, blockedShortId=$blockedShortId, " +
            "blockedOrderId=$blockedOrderId, " +
            "blockingOrder=$blockingOrder, " +
            "reconcileSeen=$reconcileSeen, earlierOrderArrived=$earlierOrderArrived, " +
            "createdOrderId=$createdOrderId, bornWithTotal=$bornWithTotal, sheet=$sheet)"
}

/**
 * Lo que falta se resuelve en una hoja encima del checkout, sin salir de él: al terminar, la hoja se cierra con el dato
 * ya aplicado. Solo hay una abierta a la vez; atrás o tocar fuera la cierran sin aplicar nada.
 */
sealed interface CheckoutSheet {
    /** Las direcciones guardadas: elegir una es un toque; desde aquí también se agrega otra. */
    data object ChooseAddress : CheckoutSheet

    data object AddAddress : CheckoutSheet

    data class EditAddress(
        val id: String,
    ) : CheckoutSheet

    data object VerifyPhone : CheckoutSheet

    /** El nombre con el que se hace el pedido: se corrige aquí, sin tocar el perfil de la cuenta. */
    data object EditName : CheckoutSheet

    /** La cuenta aún no tiene perfil: falta el nombre. */
    data object CompleteProfile : CheckoutSheet

    /**
     * Sin ubicación al confirmar un pedido a domicilio que se paga al recibir. [noPermission]: sin permiso (si no,
     * sin señal); [afterRetry]: es el resultado de un «Intentar de nuevo».
     */
    data class GpsBlock(
        val noPermission: Boolean,
        val afterRetry: Boolean,
    ) : CheckoutSheet

    /** La fase del checkout en la que esta hoja tiene sentido: fuera de ella no se abre ni se aplica. */
    val phase: CheckoutPhase
        get() = if (this == CompleteProfile) CheckoutPhase.ProfileRequired else CheckoutPhase.Form
}

/**
 * La hoja que abre el botón fijo cuando dice qué falta, o `null` si lo que falta se resuelve en el propio formulario
 * (el nombre, el pago) o el botón hace otra cosa. Una dirección incompleta se corrige; sin dirección elegida, se agrega.
 */
fun Cta.sheet(selectedAddressId: String?): CheckoutSheet? =
    when (this) {
        Cta.NeedAddress -> {
            CheckoutSheet.AddAddress
        }

        Cta.NeedFixAddress, Cta.NeedReference, Cta.NeedPin -> {
            selectedAddressId?.let(CheckoutSheet::EditAddress) ?: CheckoutSheet.AddAddress
        }

        Cta.NeedPhone -> {
            CheckoutSheet.VerifyPhone
        }

        Cta.NeedName -> {
            CheckoutSheet.EditName
        }

        else -> {
            null
        }
    }

/** Qué dice y qué hace el botón fijo. */
sealed interface Cta {
    data object Sending : Cta

    /** Se envía, pero antes se espera la lectura de la ubicación: «Verificando tu ubicación…» (como la web). */
    data object Locating : Cta

    data object Calculating : Cta

    data object QuoteProblem : Cta

    data object NeedName : Cta

    data object NeedAddress : Cta

    data object NeedFixAddress : Cta

    data object NeedReference : Cta

    data object NeedPin : Cta

    data object NeedPhone : Cta

    data object NeedPay : Cta

    data object NeedCash : Cta

    data class Ready(
        val total: BigDecimal,
    ) : Cta

    /** Solo [Ready] crea el pedido. */
    val canConfirm: Boolean get() = this is Ready
}

/**
 * Lo que falta se resuelve en la sección de pago: el botón baja hasta ella. El método puede venir propuesto ([defaultPayMethod],
 * D-50: el del último pedido, si este lo permite); el monto del efectivo no, así que [Cta.NeedCash] sale siempre que se
 * propone efectivo (decisión de Jesús, 2026-12-26, que cambia la del 2026-11-23).
 */
val Cta.goesToPayment: Boolean get() = this == Cta.NeedPay || this == Cta.NeedCash

/** Lo que falta para confirmar, en el orden de la web (`useCheckoutValidation`). */
fun ctaOf(state: CheckoutUiState): Cta {
    val quote = state.quote
    return when {
        state.sending && state.locating -> Cta.Locating

        state.sending -> Cta.Sending

        state.name.trim().isEmpty() -> Cta.NeedName

        !state.isPickup && addressNeed(
            state.selectedAddress,
        ) != null -> checkNotNull(addressNeed(state.selectedAddress))

        !state.phoneVerified -> Cta.NeedPhone

        state.quoteStatus == QuoteStatus.Loading -> Cta.Calculating

        quote == null || state.quoteStatus != QuoteStatus.Ready -> Cta.QuoteProblem

        state.pay == null -> Cta.NeedPay

        state.pay == PayMethod.Cash && !cashOk(state, quote) -> Cta.NeedCash

        else -> Cta.Ready(quote.total)
    }
}

private fun addressNeed(address: AddressUi?): Cta? =
    when {
        address == null -> Cta.NeedAddress
        !address.lineOk -> Cta.NeedFixAddress
        !address.referenceOk -> Cta.NeedReference
        !address.hasLocation -> Cta.NeedPin
        else -> null
    }

private fun cashOk(
    state: CheckoutUiState,
    quote: QuoteView,
): Boolean {
    val rules = quote.cash ?: return false
    val exact = state.cash is CashChoice.Exact
    return checkCash(state.cash.payingWith(quote.total), quote.total, rules, exact) is CashCheck.Ok
}
