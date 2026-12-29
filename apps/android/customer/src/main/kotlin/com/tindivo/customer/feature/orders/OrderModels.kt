package com.tindivo.customer.feature.orders

import com.tindivo.customer.feature.PayMethod
import java.time.Instant
import java.util.UUID

/** Lo que dice el título grande de un pedido en curso o entregado (textos literales de la web). */
internal enum class OrderHero {
    Received,

    /** Paga al recibir y el negocio todavía valida (`validando`); sin plazo del servidor se dice «revisando tu pedido». */
    CallToConfirm,
    AwaitingAvailability,

    /** El restaurante ya aceptó un pedido de pago al recibir (`confirmed`): ya no se «está confirmando». */
    Accepted,
    PayNow,

    /** El plazo para pagar venció y el servidor aún no dice en qué quedó: no se manda pagar (C1-007). */
    PaymentExpired,

    /** El pedido espera el pago, pero no consta que se pueda pagar ahora: lo explica la sección de pago (C1D-001). */
    PaymentOnHold,
    VerifyingProof,
    PaymentVerified,
    Preparing,
    OnTheWay,
    ReadyForPickup,
    Delivered,
    PickedUp,
    Unknown,
}

/** Qué título y subtítulo lleva un pedido cancelado, según su `cancelReason` (y el método, para `no_show`). */
internal enum class CancelCopy {
    CustomerCancelled,
    PrepayTimeout,
    PrepayProofNotReviewed,
    PrepayProofRejected,
    BusinessNoResponse,
    CouldNotConfirm,
    BusinessCancelled,
    AdminCancelled,
    ProofRejected,
    PickupNoShow,
    DeliveryNoShow,
    Generic,
}

/** Estado del comprobante de pago que dice la API; lo desconocido no se representa (se trata como sin dato). */
internal enum class ProofStatus {
    Pending,
    Verified,
    Rejected,
    ;

    companion object {
        fun fromApi(value: String?): ProofStatus? =
            when (value) {
                "pending" -> Pending
                "verified" -> Verified
                "rejected" -> Rejected
                else -> null
            }
    }
}

/** Lo que el titular necesita saber del pago de un pedido. */
internal data class PaymentFacts(
    val prepaid: Boolean,
    /**
     * Hubo un comprobante real (`proofAttempt >= 1`, migración 0095). Hace las veces del `proofUrl` de la web, que la
     * API REST no expone. Tras un rechazo sigue en `true`: así la app nunca dice «sin costo» a quien pudo haber pagado.
     */
    val proofSent: Boolean,
    val verified: Boolean,
    /**
     * `paymentProofStatus` del detalle: `pending`, `verified`, `rejected` o `null` (sin comprobante). El enum es abierto:
     * un valor que esta versión no conoce llega como `null`, nunca rompe.
     */
    val proofStatus: ProofStatus? = null,
    /**
     * Pago único con entrega (`pending_yape`, servidor 0302): el cliente paga por Yape o Plin directo al negocio después
     * de que este acepta. Como en el prepago, Tindivo no ve ese dinero, así que no se afirma que no se cobró nada; y si
     * mandó captura o el negocio confirmó, ya pagó (DA-28: la cancelación registra su devolución, 0306).
     */
    val singlePay: Boolean = false,
    /** Efectivo (`pending_cash`). Un pago mixto o un método que esta versión no conoce no lo son. */
    val cash: Boolean = !prepaid && !singlePay,
) {
    /** El dinero pudo salir por Yape o Plin hacia el negocio: prepago o pago único. */
    val digital: Boolean get() = prepaid || singlePay

    /** Lo que la web llama `yaPago` en `cancelledCopy`, extendido al pago único. */
    val alreadyPaid: Boolean get() = digital && (proofSent || verified)

    /**
     * No consta que no se haya cobrado nada: solo consta en efectivo sin verificar. En un recojo la caja cobra al aceptar
     * (0224), y eso no es [alreadyPaid]: pagó en el mostrador, no «envió» su pago.
     */
    val mayHavePaid: Boolean get() = !cash || verified
}

internal sealed interface OrderHeadline {
    data class Progress(
        val hero: OrderHero,
    ) : OrderHeadline

    /**
     * [alreadyPaid]: es prepago y ya mandó comprobante o se verificó su pago. Entonces la web no dice «sin costo» ni
     * «no se te cobró nada»: pide escribir por WhatsApp para coordinar el dinero.
     */
    data class Cancelled(
        val copy: CancelCopy,
        val alreadyPaid: Boolean = false,
        /**
         * No consta que no se cobró nada ([PaymentFacts.mayHavePaid]): prepago, Yape, mixto o efectivo que ya cobró la
         * caja. Entonces nunca se dice «no se cobró».
         */
        val mayHavePaid: Boolean = false,
    ) : OrderHeadline
}

/** Una tarjeta del historial. Los importes ya son texto de pantalla; [total] es el campo `total` de la API. */
internal data class OrderCardUi(
    val id: UUID,
    val shortId: String,
    val businessName: String?,
    val phase: OrderPhase,
    val isPickup: Boolean,
    val itemsSummary: String,
    val createdAt: RelativeDate,
    val total: String,
    /** El negocio del pedido. */
    val businessId: UUID,
    /** Candidato a «Volver a pedir»: solo un pedido entregado. [orderSections] deja uno: el último entregado. */
    val reorderable: Boolean,
    /** Prepago esperando el pago: en la portada es «Falta tu pago», no «Pedido en curso». */
    val awaitingPayment: Boolean = false,
    /** Cancelado por `proof_rejected_final`: la fila ofrece «Ver caso de pago» (CUS-ORD-003). */
    val paymentCase: Boolean = false,
)

internal data class OrdersPageUi(
    val items: List<OrderCardUi>,
    val nextCursor: String?,
)

/** Una opción elegida de un plato; [extra] solo viene si cuesta algo (`+S/ 2.50`). */
internal data class OrderOptionUi(
    val group: String,
    val name: String,
    val extra: String?,
)

internal data class OrderLineUi(
    val quantity: Int,
    val name: String,
    val note: String?,
    val lineTotal: String,
    val options: List<OrderOptionUi>,
)

/** El vuelto que pide quien paga en efectivo: un importe, o «importe exacto». */
internal sealed interface CashChange {
    data class Amount(
        val text: String,
    ) : CashChange

    data object Exact : CashChange
}

internal data class CashPaymentUi(
    val paysWith: String,
    val change: CashChange,
)

/**
 * El motorizado: solo su nombre completo y si llegó a la puerta con el pedido sin entregar (CUS-TRK-021). El cliente no
 * recibe ni usa su teléfono, su WhatsApp ni su placa. Su `toString` no lleva el nombre: el detalle que lo contiene tampoco.
 */
internal data class DriverUi(
    val name: String,
    val atDoor: Boolean,
) {
    override fun toString(): String = "DriverUi(atDoor=$atDoor)"
}

internal data class OrderDetailUi(
    val id: UUID,
    val shortId: String,
    val businessName: String?,
    val phase: OrderPhase,
    val headline: OrderHeadline,
    val isPickup: Boolean,
    val lines: List<OrderLineUi>,
    val deliveryFee: String,
    val total: String,
    /** «Total pagado» en vez de «Total»: solo con el pago ya verificado, nunca por haber subido un comprobante. */
    val totalPaid: Boolean,
    val cash: CashPaymentUi?,
    val address: String?,
    val reference: String?,
    val customerNotes: String?,
    val driver: DriverUi?,
    /**
     * Comprobante rechazado del todo (`proof_rejected_final`): la app no apela; el detalle manda a WhatsApp de soporte
     * con el código del pedido (decisión de Jesús, 2026-11-10).
     */
    val appealViaSupport: Boolean,
    /** Prepago esperando el pago: el detalle muestra «Paga tu pedido» para subir el comprobante. */
    val awaitingPrepayment: Boolean = false,
    /**
     * `proofAttempt` del detalle: cuántos comprobantes se subieron. Sube con cada captura, así que distingue un rechazo
     * aunque el detalle no llegue a ver `validando` en medio.
     */
    val proofAttempts: Int = 0,
    /** Yape o Plin al motorizado en un delivery ya aceptado: el detalle puede ofrecer la tarjeta de captura opcional. */
    val offersOptionalProof: Boolean = false,
    /** Si el detalle ofrece cancelar y con qué aviso ([cancelOfferOf]). */
    val cancel: CancelOffer = CancelOffer.None,
    /** Espera a que el negocio acepte (`pending_acceptance`): se enseña la espera con su cuenta atrás. */
    val waitingForBusiness: Boolean = false,
    val etaStage: EtaStage = EtaStage.InProgress,
    val estimatedReadyAt: Instant? = null,
    val travel: TravelRange? = null,
    /** El `status` tal cual: decide cuándo se ofrecen los avisos (`pushOfferMoment`). */
    val status: String = "",
    /** El plazo que corre ahora, como lo manda el servidor (`currentWait`); `null` si ninguno o una API anterior. */
    val currentWait: CurrentWait? = null,
    /** Pedido de prepago: nunca se le dice «no pagas nada». */
    val prepaid: Boolean = false,
    /** Ya mandó un comprobante: decide si la revisión es «de tu pago» o «de tu pedido». */
    val proofSent: Boolean = false,
    /** Cómo se paga, para decirlo en la espera y en el resumen; `null` si es mixto o esta versión no lo conoce. */
    val payMethod: PayMethod? = null,
    /** El `amount` del detalle: lo pedido sin el envío. El servidor calcula `total` sumándole `deliveryFee`. */
    val subtotal: String? = null,
)

/**
 * Si el detalle ofrece cancelar, y con qué aviso de dinero. Dice lo mismo que `isCancellable` de la web y que la RPC
 * `cancel_customer_order` (0169); de todos modos manda el servidor, que puede responder que ya no se puede.
 */
internal enum class CancelOffer {
    None,

    /** Paga al recibir (`validando` o `pending_acceptance`): «No se te cobrará nada». */
    PayOnDelivery,

    /** Prepago antes de que el negocio acepte y sin pago a la vista: «Todavía no has pagado nada…». */
    Prepaid,

    /**
     * Prepago en la ventana, pero con comprobante enviado o pago verificado: pudo haber dinero de por medio, así que la
     * app nunca dice «sin costo» ni «no se te cobrará»; para cancelar, WhatsApp de soporte.
     */
    ViaSupport,
}
