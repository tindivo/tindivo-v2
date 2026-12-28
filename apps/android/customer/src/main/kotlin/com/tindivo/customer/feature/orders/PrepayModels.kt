package com.tindivo.customer.feature.orders

import com.tindivo.core.network.AppError
import com.tindivo.core.network.generated.model.GetPrepayInfo200ResponseData
import com.tindivo.customer.session.sha256Hex

/** La billetera de la cuenta del negocio; [Other] es una que esta versión no conoce (CLI-2). */
internal enum class PayWallet { Yape, Plin, Other }

/** A quién se le paga. [qrUrl] es la imagen del QR, si el negocio la subió. */
internal data class PrepayPayee(
    val wallet: PayWallet?,
    val accountNumber: String,
    val accountName: String?,
    val qrUrl: String?,
)

/**
 * Lo que la sección de pago necesita del servidor. [lastTry]: ya se rechazó un comprobante y queda un solo intento. El
 * plazo para pagar no sale de aquí: es el `currentWait` de tipo `payment` del detalle del pedido
 * ([PrepayViewModel.onPaymentWait]).
 *
 * Pago único con captura opcional (`proofOptional`): [optional] es ese modo (no tiene plazo);
 * [canUpload] es `canUploadProof`, lo que el servidor deja hacer; [proofInReview], que ya hay una captura pendiente
 * de revisión; [paymentConfirmed], que el negocio ya confirmó el pago; [outOfTries], que rechazó las dos capturas y ya solo
 * queda pagar en la puerta (CA-PAY-P9). La app no lo deduce del estado del pedido.
 */
internal data class PrepayDetails(
    val businessName: String,
    val payee: PrepayPayee?,
    val lastTry: Boolean,
    val optional: Boolean = false,
    val canUpload: Boolean = true,
    val proofInReview: Boolean = false,
    val paymentConfirmed: Boolean = false,
    val outOfTries: Boolean = false,
)

internal sealed interface PrepayInfoState {
    /** Todavía no se pidió (el pedido no espera pago) o la sesión se cerró. */
    data object Idle : PrepayInfoState

    data object Loading : PrepayInfoState

    data class Failed(
        val error: AppError,
    ) : PrepayInfoState

    /** El servidor dice que el pedido ya no espera el comprobante: la sección no ofrece subir nada. */
    data object NotAwaiting : PrepayInfoState

    data class Ready(
        val details: PrepayDetails,
    ) : PrepayInfoState
}

/** El tiempo que queda para pagar, en minutos enteros redondeados hacia arriba, según el plazo de pago del servidor. */
internal sealed interface PrepayCountdown {
    /** [urgent]: el último tramo del plazo ([urgentFromMillis]), que sale del tiempo real y no de los [minutes] que se ven. */
    data class Remaining(
        val minutes: Long,
        val urgent: Boolean = false,
    ) : PrepayCountdown

    data object Expired : PrepayCountdown
}

/**
 * En qué va el pedido respecto al pago: su `status` y cuántos comprobantes lleva. Un plazo vencido solo habla de la vez en
 * que venció: si esto cambia, ya no cuenta (C1-007).
 */
internal data class PaymentTurn(
    val status: String,
    val proofAttempts: Int,
    /** El prepago obligatorio; `false`: el pago único con captura opcional, o un pedido que no se paga por adelantado. */
    val prepaid: Boolean = true,
    /** El detalle ya trae el pago confirmado por el negocio. */
    val paid: Boolean = false,
)

/**
 * El monto tal como se pega en Yape o Plin: solo el número con punto decimal. [amount] llega del servidor ya con
 * «S/» (y, si pasa de mil, con coma de miles); la app no calcula ni redondea nada.
 */
internal fun amountToCopy(amount: String): String = amount.filter { it.isDigit() || it == '.' }

/** Por qué no se pudo enviar el comprobante, y qué se le ofrece a la persona. */
internal sealed interface SendProblem {
    /** Sin conexión o corte: se conserva la foto y se puede reintentar. */
    data object Offline : SendProblem

    /** La foto no se pudo leer como imagen: hay que elegir otra. */
    data object Unreadable : SendProblem

    data object TooLarge : SendProblem

    /** Un HEIC en Android 8, que no lo decodifica: se pide una captura de pantalla (CUS-PAY-003). */
    data object HeicUnsupported : SendProblem

    /** El servidor lo rechazó y lo explicó ([detail] es su texto, si lo trae). */
    data class Rejected(
        val detail: String?,
    ) : SendProblem

    /** El celular no pudo dejar constancia del envío: no se confirmó nada y se puede reintentar (C1D-003). */
    data object NotSaved : SendProblem

    /** Algo que no se pudo leer o no se esperaba. */
    data object Generic : SendProblem
}

internal sealed interface SendState {
    data object Idle : SendState

    data object Sending : SendState

    data object Sent : SendState

    data class Failed(
        val problem: SendProblem,
    ) : SendState
}

/**
 * La sección «Paga tu pedido». [photo] es el `Uri` (en texto) de la foto elegida; `toString` no lo muestra.
 * [refreshRequests] sube cada vez que el detalle del pedido debe volver a consultarse (el comprobante llegó, o el
 * servidor dijo que el estado cambió).
 */
internal data class PrepayUiState(
    val info: PrepayInfoState = PrepayInfoState.Idle,
    val countdown: PrepayCountdown? = null,
    val photo: String? = null,
    val send: SendState = SendState.Idle,
    val refreshRequests: Int = 0,
    /** Se está releyendo `prepay-info` tras un envío incierto o un 409: hasta que llegue no hay selector ni envío. */
    val reconciling: Boolean = false,
    /**
     * Se mandó confirmar una captura y no se sabe si el servidor la registró (la respuesta se perdió): mientras no
     * conste, nada vuelve a mandar pagar. Lo levanta lo que diga el servidor, no el tiempo (C1D-003).
     */
    val proofUncertain: Boolean = false,
    /**
     * Con la captura incierta, el servidor rechazó el reenvío: ya contestó, y falta releer en qué quedó el pedido. Hasta
     * entonces no se ofrece mandar la misma: puede ser la que el negocio acaba de rechazar (I-1). Si al releer no consta
     * nada, la de antes sigue incierta y se puede mandar otra.
     */
    val resendRefused: Boolean = false,
    /**
     * Quizá ya se transfirió, así que no se enseña a quién pagar: se quiso mandar una captura y no consta que llegara
     * (C1D-003), o el registro de este celular se perdió, o no se puede leer o escribir (C1D-005). Lo levanta el servidor, o
     * la persona si dice que todavía no pagó.
     */
    val recordUnknown: Boolean = false,
    /** Todavía no se leyó ese registro: no se dice «Paga», porque puede constar una captura incierta (C1D-003). */
    val recordPending: Boolean = false,
    /** Con [recordUnknown], la persona dijo que no pagó y el celular no lo pudo guardar: le falta espacio. */
    val recordBlocked: Boolean = false,
    /** Con [recordUnknown], consta que se quiso mandar una captura y no que llegara (C1D-003). */
    val tried: Boolean = false,
) {
    /** Hay una captura incierta, o no se sabe si la hay. */
    val inDoubt: Boolean
        get() = proofUncertain || recordUnknown

    /**
     * Se puede tocar «Todavía no pagué»: con los datos ya leídos, para que la respuesta enseñe cómo pagar, y sin una captura
     * que quizá llegó. También justo después de un envío que falló: quien no pagó no tiene que adivinar cómo seguir.
     */
    val canSayNotPaid: Boolean
        get() =
            recordUnknown &&
                !proofUncertain &&
                !reconciling &&
                info is PrepayInfoState.Ready &&
                send !is SendState.Sending

    /** Se puede tocar «Enviar comprobante». */
    val canSend: Boolean
        get() =
            info is PrepayInfoState.Ready &&
                info.details.allowsProof &&
                !reconciling &&
                photo != null &&
                send !is SendState.Sending &&
                send !is SendState.Sent &&
                countdown != PrepayCountdown.Expired

    /**
     * Se ofrece elegir la captura y enviarla: solo con la oferta de pago a la vista (sin ella no hay nada que pagar,
     * CAX-002), ni ya enviada (no se reemplaza) ni con el plazo vencido.
     */
    val showsProofPicker: Boolean
        get() =
            info is PrepayInfoState.Ready &&
                info.details.allowsProof &&
                !reconciling &&
                send !is SendState.Sent &&
                countdown != PrepayCountdown.Expired

    /**
     * El plazo venció sin una captura enviada: ya no se manda pagar ni se enseña a quién (C1-007). El pago opcional no
     * tiene plazo, así que nunca vence.
     */
    val expiredUnpaid: Boolean
        get() =
            countdown == PrepayCountdown.Expired &&
                send !is SendState.Sent &&
                (info as? PrepayInfoState.Ready)?.details?.optional != true

    /** Consta que queda tiempo para pagar: sin esto, el prepago normal no manda transferir (C1D-001). */
    val hasTimeLeft: Boolean
        get() = countdown is PrepayCountdown.Remaining

    /**
     * El pedido espera el pago y no se sabe hasta cuándo: `currentWait` no llegó (el servidor no pudo leer los plazos) o es
     * de otro tipo. No se manda transferir ni se dice que venció; se resuelve con la siguiente lectura que traiga el plazo.
     */
    val deadlineUnknown: Boolean
        get() =
            countdown == null &&
                send !is SendState.Sent &&
                info is PrepayInfoState.Ready &&
                !info.details.optional

    /**
     * No se manda transferir ni se enseña a quién, sin pago confirmado ni captura en revisión, porque no hay cuenta a la que
     * pagar (no hay una publicada, o el servidor la retira al no saber si el negocio puede confirmar el ingreso, C1P-R1-001),
     * o porque en el pago opcional ya no se puede subir la captura: queda pagarle al motorizado (CA-PAY-P9).
     */
    val holdsTransfer: Boolean
        get() =
            info is PrepayInfoState.Ready &&
                info.details.run {
                    !proofInReview && !paymentConfirmed && (payee == null || (optional && !canUpload))
                } &&
                send !is SendState.Sent

    /** El modo opcional ya leído. */
    val isOptional: Boolean
        get() = info is PrepayInfoState.Ready && info.details.optional

    /**
     * La tarjeta de pago opcional: con la carga fallida (para poder reintentar), con el modo opcional ya leído, o si la
     * oferta se retiró con una captura en duda, que no llegó o sin enviar: sin datos para pagar, pero avisando de que no
     * transfiera de nuevo (C1D-003).
     */
    val showsOptionalCard: Boolean
        get() = info is PrepayInfoState.Failed || isOptional || doubtOutlivesOffer

    /**
     * El servidor ya no ofrece pagar, y eso no dice qué pasó con la captura en duda, ni con lo que se pagó si no llegó o si
     * solo se había elegido ([photo]).
     */
    val doubtOutlivesOffer: Boolean
        get() = info is PrepayInfoState.NotAwaiting && (proofUncertain || tried || photo != null)

    /** Sin el `Uri` de la foto: dice si hay una elegida, no cuál (CAX-003). */
    override fun toString(): String =
        "PrepayUiState(info=$info, countdown=$countdown, photo=${photo?.let { REDACTED }}, send=$send, " +
            "refreshRequests=$refreshRequests, reconciling=$reconciling, proofUncertain=$proofUncertain, " +
            "resendRefused=$resendRefused, recordUnknown=$recordUnknown, recordPending=$recordPending, " +
            "recordBlocked=$recordBlocked, tried=$tried)"

    /** El servidor ya dijo qué pasó con la captura. */
    fun withoutDoubt(): PrepayUiState =
        copy(
            proofUncertain = false,
            resendRefused = false,
            recordUnknown = false,
            recordBlocked = false,
            tried = false,
        )
}

/**
 * La cabecera del pedido según lo que ya pasó en la sección de pago: el detalle tarda en volver a consultarse, y
 * «Paga ahora» no puede quedarse con el plazo vencido, ni con la captura ya enviada, ni cuando el servidor dijo que ya no
 * espera el pago (C1-007), ni mientras no conste que queda tiempo (C1D-001) o a quién pagar, ni con una captura que quizá llegó
 * (C1D-003) o sin saber si la hubo, también mientras se lee el registro (C1D-005), ni mientras sube. Con [paid], el detalle
 * ya trae el pago confirmado: manda sobre lo que diga la sección (C1D-002).
 */
internal fun OrderHeadline.withPrepay(
    prepay: PrepayUiState,
    paid: Boolean = false,
): OrderHeadline =
    when {
        this != OrderHeadline.Progress(OrderHero.PayNow) -> {
            this
        }

        paid -> {
            OrderHeadline.Progress(OrderHero.PaymentOnHold)
        }

        prepay.send is SendState.Sent -> {
            OrderHeadline.Progress(OrderHero.VerifyingProof)
        }

        prepay.proofUncertain || (prepay.send is SendState.Sending && !prepay.expiredUnpaid) -> {
            OrderHeadline.Progress(OrderHero.PaymentOnHold)
        }

        prepay.expiredUnpaid || prepay.info is PrepayInfoState.NotAwaiting -> {
            OrderHeadline.Progress(OrderHero.PaymentExpired)
        }

        !prepay.hasTimeLeft || prepay.recordUnknown || prepay.recordPending || prepay.holdsTransfer -> {
            OrderHeadline.Progress(OrderHero.PaymentOnHold)
        }

        else -> {
            this
        }
    }

/** El servidor deja subir captura, y no hay ya una en revisión ni el pago confirmado. */
private val PrepayDetails.allowsProof: Boolean
    get() = canUpload && !proofInReview && !paymentConfirmed

/** Lo que se muestra en `toString` en lugar de un `Uri`, una ruta del bucket o una URL firmada. */
internal const val REDACTED = "***"

/** Para qué se ofrece subir la captura: cambia cómo se presenta, no lo que hace. */
internal enum class ProofPickerUse {
    /** El último de los pasos para pagar. */
    Step,

    /** Sin mandar pagar: solo para quien ya transfirió (C1D-001). */
    AlreadyPaid,

    /** Una captura que quizá llegó: se ofrece mandarla de nuevo (C1D-003). */
    Resend,

    /** Una que no llegó: el aviso ya lo dice, así que va sin título y con la foto pequeña, para que «Reintentar» se vea. */
    Retry,
}

/** Lo que la sección puede pedirle a su ViewModel. */
internal data class PrepayActions(
    val load: () -> Unit = {},
    val retryInfo: () -> Unit = {},
    val onPhotoPicked: (String?) -> Unit = {},
    val send: () -> Unit = {},
    val notPaidYet: () -> Unit = {},
    /**
     * La pantalla volvió a la vista (STARTED o RESUMED): la cuenta del plazo se vuelve a mirar con el reloj de ahora.
     * Sin valor por defecto a propósito: quien arma las acciones tiene que decir qué hace (C1-002).
     */
    val onForeground: () -> Unit,
)

internal const val AWAITING_PAYMENT = "awaiting_payment"
private const val PROOF_IN_REVIEW = "validando"
private const val PENDING_ACCEPTANCE = "pending_acceptance"

/** Antes de que el negocio acepte no se pudo mandar ninguna captura. */
private const val NO_ATTEMPTS = 0
private const val PENDING = "pending"
private const val REJECTED = "rejected"

/** El pedido ya terminó: no queda nada que pagar, ni siquiera «al motorizado» (CAX-002). */
private val FINISHED_STATUSES = setOf("cancelled", "delivered")

/** En el prepago, el servidor solo pasa a estos estados cuando el negocio aprueba la captura: el pago está confirmado. */
private val AFTER_PREPAYMENT =
    setOf(
        "confirmed",
        "preparing",
        "waiting_driver",
        "heading_to_restaurant",
        "waiting_at_restaurant",
        "picked_up",
        "ready_for_pickup",
    )
private const val MILLIS_PER_MINUTE = 60_000L

/**
 * Lo que se muestra de `prepay-info`. El plazo no se calcula aquí: `awaitingPaymentAt` es `orders.updated_at` (lo dice
 * el contrato), no la hora en que empezó a correr el pago, así que no sirve para ninguna cuenta.
 */
internal fun GetPrepayInfo200ResponseData.toPrepayState(): PrepayInfoState {
    if (proofOptional) return if (status in FINISHED_STATUSES) PrepayInfoState.NotAwaiting else optionalState()
    // Con el pago ya confirmado no hay nada que ofrecer, diga lo que diga el estado (C1D-002).
    val awaiting = status == AWAITING_PAYMENT && canUploadProof && paymentVerifiedAt == null
    if (!awaiting) return PrepayInfoState.NotAwaiting
    return PrepayInfoState.Ready(
        PrepayDetails(businessName = businessName, payee = payee(), lastTry = proofAttempt == 1),
    )
}

/** El pedido terminó, según `prepay-info`. Que solo deje de ofrecer el pago no es esto (C1D-003). */
internal val GetPrepayInfo200ResponseData.isFinished: Boolean
    get() = status in FINISHED_STATUSES

/** Ya no queda nada que pagar, así que ninguna captura importa: el pago está confirmado o el pedido terminó. */
internal val GetPrepayInfo200ResponseData.closesDoubts: Boolean
    get() = paymentVerifiedAt != null || isFinished

/** Lo que el servidor tiene, para compararlo con lo anotado aquí. `comprobantePrepagoUrl` es la ruta en Storage, no una URL. */
internal fun GetPrepayInfo200ResponseData.serverProof(): ServerProof =
    ServerProof(attempts = proofAttempt, print = comprobantePrepagoUrl?.let(::sha256Hex))

/** El servidor tiene una captura de este pedido y el negocio todavía no la revisó. */
internal fun GetPrepayInfo200ResponseData.hasProofInReview(): Boolean =
    status == PROOF_IN_REVIEW || (paymentProofStatus == PENDING && paymentVerifiedAt == null)

/** Los intentos que había antes de la captura que está en revisión; sin ninguna, los que hay. */
internal fun GetPrepayInfo200ResponseData.attemptsBeforeReview(): Int =
    if (hasProofInReview()) (proofAttempt - 1).coerceAtLeast(0) else proofAttempt

/** El pedido pasó a que el negocio revise la captura. */
internal val PaymentTurn.isProofInReview: Boolean
    get() = status == PROOF_IN_REVIEW

/** El intento de la captura en revisión; `null`: ninguna. «Validando» sin intentos es la llamada de antes de aceptar. */
internal val PaymentTurn.proofInReview: Int?
    get() = proofAttempts.takeIf { isProofInReview && it > 0 }

/** Habla de una captura anterior a la que importa: el servidor ya había dicho que llevaba [known] intentos. */
internal fun PaymentTurn.isLate(known: Int): Boolean =
    when {
        paid -> false
        status == AWAITING_PAYMENT -> proofAttempts <= known
        else -> (proofInReview ?: Int.MAX_VALUE) <= known
    }

/**
 * Hasta qué intento aclara el detalle las capturas en duda ([ProofDoubts.settle]); `null`: no dice nada de ellas. Todas, con el
 * pago confirmado o el pedido terminado. Antes de que el negocio acepte no se pudo mandar ninguna: aclara un registro perdido,
 * pero no borra una que sí consta. Una en revisión, o rechazada, puede ser de otro aparato y el detalle no dice cuál es: lo mira
 * `prepay-info` ([ProofDoubts.answer]). Que el pedido cambie a otro estado (uno que esta versión no conoce, o el siguiente del
 * pago opcional) no resuelve nada (C1D-003).
 */
internal val PaymentTurn.settledAttempts: Int?
    get() =
        when {
            paid || status in FINISHED_STATUSES -> ALL_ATTEMPTS

            status == PENDING_ACCEPTANCE -> NO_ATTEMPTS

            !prepaid -> null

            // Sin intentos es la llamada de antes de aceptar; con uno, no dice de qué aparato es.
            isProofInReview -> NO_ATTEMPTS.takeIf { proofAttempts == 0 }

            status in AFTER_PREPAYMENT -> ALL_ATTEMPTS

            else -> null
        }

/**
 * El pago único con captura opcional: sin plazo (no hay cancelación por falta de pago) y con lo que dice el servidor
 * de lo que se puede hacer, la revisión y la confirmación.
 */
private fun GetPrepayInfo200ResponseData.optionalState(): PrepayInfoState.Ready =
    PrepayInfoState.Ready(
        PrepayDetails(
            businessName = businessName,
            payee = payee(),
            lastTry = canUploadProof && proofAttempt == 1 && paymentProofStatus == REJECTED,
            optional = true,
            canUpload = canUploadProof,
            // Un ingreso ya confirmado nunca está «en revisión», diga lo que diga el estado de la captura.
            proofInReview = paymentProofStatus == PENDING && paymentVerifiedAt == null,
            paymentConfirmed = paymentVerifiedAt != null,
            outOfTries = !canUploadProof && proofAttempt >= MAX_PROOF_ATTEMPTS && paymentProofStatus == REJECTED,
        ),
    )

/** Dos capturas por pedido (CUS-PAY-005): las cuenta y las corta el servidor. */
private const val MAX_PROOF_ATTEMPTS = 2

private fun GetPrepayInfo200ResponseData.payee(): PrepayPayee? {
    val qr = paymentQr
    val fallbackNumber = yapeNumber
    return when {
        qr != null -> PrepayPayee(walletOf(qr.wallet), qr.accountNumber, qr.accountName.ifBlank { null }, qr.qrUrl)
        fallbackNumber != null -> PrepayPayee(wallet = null, fallbackNumber, accountName = null, qrUrl)
        else -> null
    }
}

private fun walletOf(wire: String): PayWallet =
    when (wire) {
        "yape" -> PayWallet.Yape
        "plin" -> PayWallet.Plin
        else -> PayWallet.Other
    }

/**
 * Cuánto le queda al plazo de pago [wait] visto desde el reloj monótono [nowNanos]: minutos redondeados hacia arriba, o
 * vencido. Un plazo que el servidor ya manda vencido (0 s) sale vencido.
 */
internal fun countdownAt(
    wait: CurrentWait,
    nowNanos: Long,
): PrepayCountdown {
    val millis = wait.leftMillisAt(nowNanos)
    if (millis <= 0) return PrepayCountdown.Expired
    return PrepayCountdown.Remaining(
        minutes = (millis + MILLIS_PER_MINUTE - 1) / MILLIS_PER_MINUTE,
        urgent = millis <= wait.urgentFromMillis(),
    )
}

/** Cuánto falta para que cambie lo que dice [countdownAt]: el próximo minuto entero, volverse urgente o el vencimiento. */
internal fun millisUntilNextChange(
    wait: CurrentWait,
    nowNanos: Long,
): Long {
    val left = wait.leftMillisAt(nowNanos)
    val rest = left % MILLIS_PER_MINUTE
    val toMinute = if (rest <= 0L) MILLIS_PER_MINUTE else rest
    val toUrgent = left - wait.urgentFromMillis()
    return if (toUrgent > 0L) minOf(toMinute, toUrgent) else toMinute
}
