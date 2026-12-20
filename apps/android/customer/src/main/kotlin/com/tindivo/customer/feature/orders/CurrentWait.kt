package com.tindivo.customer.feature.orders

import android.os.Build
import android.os.SystemClock
import androidx.annotation.StringRes
import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseDataCurrentWait
import com.tindivo.customer.R
import com.tindivo.customer.ui.fields.formatPePhone
import com.tindivo.customer.ui.fields.normalizePePhoneInput
import java.time.Instant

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

/**
 * El plazo que manda el servidor. [remainingSeconds] es lo que quedaba **al recibir la respuesta**; [anchorNanos] es el
 * reloj monótono ([monotonicNanos]) de ese instante: la cuenta no depende de la hora del aparato.
 */
internal data class CurrentWait(
    val kind: WaitKind,
    val totalMinutes: Int,
    val remainingSeconds: Long,
    val anchorNanos: Long,
)

/** El plazo de pago lo dicen la píldora y la tarjeta de pago; los otros tres, el bloque de espera. */
internal fun CurrentWait?.showsBlock(): Boolean = this != null && kind != WaitKind.Payment

internal fun GetCustomerOrder200ResponseDataCurrentWait.toWait(anchorNanos: Long): CurrentWait? {
    val waitKind = WaitKind.fromApi(kind) ?: return null
    if (totalMinutes <= 0 || remainingSeconds < 0) return null
    return CurrentWait(waitKind, totalMinutes, remainingSeconds.toLong(), anchorNanos)
}

private const val URGENT_CAP_MILLIS = 180_000L
private const val URGENT_FRACTION = 3L
private const val MILLIS_PER_SECOND = 1_000L
private const val NANOS_PER_MILLI = 1_000_000L
private const val SECONDS_PER_MINUTE = 60L

/**
 * El reloj de [wait] a [nowNanos]. Los segundos se redondean hacia arriba (no se enseña «0:00» con tiempo todavía) y el
 * último tercio, con tope de tres minutos, es urgente. Un reloj que retrocede no estira el plazo.
 */
internal fun waitClockOf(
    wait: CurrentWait,
    nowNanos: Long,
): AcceptanceClock {
    val elapsedMillis = ((nowNanos - wait.anchorNanos) / NANOS_PER_MILLI).coerceAtLeast(0)
    val leftMillis = wait.remainingSeconds * MILLIS_PER_SECOND - elapsedMillis
    if (leftMillis <= 0) return AcceptanceClock.Overdue
    val totalMillis = wait.totalMinutes * SECONDS_PER_MINUTE * MILLIS_PER_SECOND
    val urgentFrom = minOf(totalMillis / URGENT_FRACTION, URGENT_CAP_MILLIS)
    val seconds = (leftMillis + MILLIS_PER_SECOND - 1) / MILLIS_PER_SECOND
    return AcceptanceClock.Running(secondsLeft = seconds, urgent = leftMillis <= urgentFrom)
}

/**
 * El plazo que se enseña: el del servidor; si no manda `currentWait` (una API anterior) y el pedido espera al negocio,
 * el de hoy con `prepayTimers` y `pendingAcceptanceAt`. En ningún otro caso se inventa uno.
 */
internal fun waitToShow(
    order: OrderDetailUi,
    acceptanceMinutes: Int?,
    now: Instant,
    nowNanos: Long,
): CurrentWait? = order.currentWait ?: fallbackAcceptanceWait(order, acceptanceMinutes, now, nowNanos)

private fun fallbackAcceptanceWait(
    order: OrderDetailUi,
    acceptanceMinutes: Int?,
    now: Instant,
    nowNanos: Long,
): CurrentWait? {
    val clock = acceptanceClockOf(order.pendingAcceptanceAt, acceptanceMinutes, now)
    return if (!order.waitingForBusiness || acceptanceMinutes == null || clock == null) {
        null
    } else {
        val left = (clock as? AcceptanceClock.Running)?.secondsLeft ?: 0L
        CurrentWait(WaitKind.Acceptance, acceptanceMinutes, left, nowNanos)
    }
}

/** Una frase de la segunda línea: [usesPhone] dice que su texto lleva el celular (`%1$s`). */
internal data class WaitNote(
    @param:StringRes val res: Int,
    val usesPhone: Boolean = false,
) {
    /** La misma frase sin el celular, para cuando no se conoce. */
    fun withoutPhone(): WaitNote = if (usesPhone) WaitNote(R.string.order_wait_note_call_no_phone) else this
}

internal data class WaitCopy(
    @param:StringRes val title: Int,
    val notes: List<WaitNote>,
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
        WaitNote(
            if (CancelCopy.BusinessNoResponse.nothingCharged(prepaid)) {
                R.string.order_wait_note_cancel_free
            } else {
                R.string.order_wait_note_cancel
            },
        )
    return when (kind) {
        WaitKind.Validation -> {
            WaitCopy(
                R.string.order_wait_title_validation,
                listOf(WaitNote(R.string.order_wait_note_call, true), cancels),
            )
        }

        WaitKind.Acceptance -> {
            WaitCopy(
                R.string.order_wait_title,
                if (prepaid) listOf(WaitNote(R.string.order_wait_note_pay_later)) else listOf(cancels),
            )
        }

        WaitKind.ProofReview -> {
            if (proofSent) {
                WaitCopy(R.string.order_wait_title_proof, listOf(WaitNote(R.string.order_wait_note_help)))
            } else {
                WaitCopy(R.string.order_wait_title_validation, emptyList())
            }
        }

        WaitKind.Payment -> {
            WaitCopy(R.string.order_hero_received, emptyList())
        }
    }
}

/** El celular como lo escribe el checkout («987 654 321», sin +51), o `null` si no hay un número que enseñar. */
internal fun waitPhoneOf(phone: String?): String? =
    phone
        ?.let(::normalizePePhoneInput)
        ?.takeIf { it.isNotEmpty() }
        ?.let(::formatPePhone)
