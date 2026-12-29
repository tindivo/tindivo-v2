package com.tindivo.customer.feature.orders

import android.os.Build
import android.os.SystemClock
import androidx.annotation.StringRes
import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseDataCurrentWait
import com.tindivo.customer.R

/** Qué plazo corre sobre el pedido (`currentWait.kind`). Un valor que esta versión no conoce no se representa. */
internal enum class WaitKind {
    /** El negocio valida al cliente nuevo. */
    Validation,

    /** El negocio acepta. */
    Acceptance,

    /** El cliente paga y sube la captura: lo dicen la píldora y la tarjeta de pago. */
    Payment,

    /** El negocio revisa la captura. */
    ProofReview,
    ;

    companion object {
        fun fromApi(value: String): WaitKind? =
            when (value) {
                "validation" -> Validation
                "acceptance" -> Acceptance
                "payment" -> Payment
                "proof_review" -> ProofReview
                else -> null
            }
    }
}

/**
 * El reloj monótono que ancla los plazos: `elapsedRealtimeNanos` sigue contando con el aparato dormido (`nanoTime` se
 * detiene). En una prueba de JVM sin Robolectric no hay `SystemClock` y el SDK vale 0: ahí vale `nanoTime`.
 */
internal fun monotonicNanos(): Long =
    if (Build.VERSION.SDK_INT == 0) System.nanoTime() else SystemClock.elapsedRealtimeNanos()

/** El reloj monótono como dependencia: en la app es [monotonicNanos]; en una prueba, uno que mueve la prueba. */
internal fun interface MonotonicClock {
    fun nanos(): Long
}

/**
 * El plazo que manda el servidor. [remainingSeconds] es lo que quedaba al responder; [anchorNanos] es el reloj monótono
 * ([monotonicNanos]) de ANTES de enviar la consulta: el tiempo del transporte se descuenta y la cuenta no depende de la
 * hora del aparato.
 */
internal data class CurrentWait(
    val kind: WaitKind,
    val totalMinutes: Int,
    val remainingSeconds: Long,
    val anchorNanos: Long,
)

/** El plazo de pago lo dicen la píldora y la tarjeta de pago; los otros tres, el bloque de espera. */
internal fun CurrentWait?.showsBlock(): Boolean = this != null && kind != WaitKind.Payment

/**
 * El plazo del servidor, o `null` si su `kind` es uno que esta versión no conoce (no se representa). Uno que ya venció
 * (`remainingSeconds` 0, o `totalMinutes` 0 o negativo, como lo manda el servidor cuando el cron ya aplica ese plazo) se
 * conserva como vencido: nunca se descarta para poner otro en su lugar.
 */
internal fun GetCustomerOrder200ResponseDataCurrentWait.toWait(anchorNanos: Long): CurrentWait? {
    val waitKind = WaitKind.fromApi(kind) ?: return null
    val remaining = if (totalMinutes <= 0) 0L else remainingSeconds.toLong().coerceAtLeast(0)
    return CurrentWait(waitKind, totalMinutes, remaining, anchorNanos)
}

private const val URGENT_CAP_MILLIS = 180_000L
private const val URGENT_FRACTION = 3L
private const val MILLIS_PER_SECOND = 1_000L
private const val NANOS_PER_MILLI = 1_000_000L
private const val SECONDS_PER_MINUTE = 60L

/** Lo que le queda a este plazo a [nowNanos], en milisegundos (0 o menos: vencido). Un reloj que retrocede no lo estira. */
internal fun CurrentWait.leftMillisAt(nowNanos: Long): Long {
    val elapsedMillis = ((nowNanos - anchorNanos) / NANOS_PER_MILLI).coerceAtLeast(0)
    return remainingSeconds * MILLIS_PER_SECOND - elapsedMillis
}

/** Con cuánto tiempo por delante es urgente: el último tercio del plazo, con tope de tres minutos (CUS-TRK-005). */
internal fun CurrentWait.urgentFromMillis(): Long =
    minOf(totalMinutes * SECONDS_PER_MINUTE * MILLIS_PER_SECOND / URGENT_FRACTION, URGENT_CAP_MILLIS)

/**
 * El reloj de [wait] a [nowNanos]. Los segundos se redondean hacia arriba (no se enseña «0:00» con tiempo todavía) y el
 * último tercio, con tope de tres minutos, es urgente. Un reloj que retrocede no estira el plazo.
 */
internal fun waitClockOf(
    wait: CurrentWait,
    nowNanos: Long,
): AcceptanceClock {
    val leftMillis = wait.leftMillisAt(nowNanos)
    if (leftMillis <= 0) return AcceptanceClock.Overdue
    val seconds = (leftMillis + MILLIS_PER_SECOND - 1) / MILLIS_PER_SECOND
    return AcceptanceClock.Running(secondsLeft = seconds, urgent = leftMillis <= wait.urgentFromMillis())
}

/** Lo que dice la espera: quién tiene el turno y, si hace falta, una sola línea de apoyo. */
internal data class WaitCopy(
    @param:StringRes val title: Int,
    @param:StringRes val note: Int? = null,
)

/**
 * Quién tiene el turno y qué pasa si vence (tabla de Fable, 2026-12-08). «No pagas nada» solo sale cuando
 * [nothingCharged] lo permite: en un prepago nunca. Un `proof_review` sin comprobante enviado (un prepago en
 * `validando` que aún no subió la captura) no habla de pago: es el pedido lo que se revisa.
 */
internal fun waitCopyOf(
    kind: WaitKind,
    prepaid: Boolean,
    proofSent: Boolean,
): WaitCopy {
    val cancels =
        if (CancelCopy.BusinessNoResponse.nothingCharged(prepaid)) {
            R.string.order_wait_note_cancel_free
        } else {
            R.string.order_wait_note_cancel
        }
    return when (kind) {
        WaitKind.Validation -> {
            WaitCopy(R.string.order_wait_title_validation, cancels)
        }

        WaitKind.Acceptance -> {
            WaitCopy(R.string.order_wait_title, if (prepaid) R.string.order_wait_note_pay_later else cancels)
        }

        WaitKind.ProofReview -> {
            if (proofSent) {
                WaitCopy(R.string.order_wait_title_proof, R.string.order_wait_note_help)
            } else {
                WaitCopy(R.string.order_wait_title_validation)
            }
        }

        WaitKind.Payment -> {
            WaitCopy(R.string.order_hero_received)
        }
    }
}
