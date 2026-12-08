package com.tindivo.customer.feature.reviews

import com.tindivo.core.network.generated.model.GetCustomerPendingReview200ResponseData
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeParseException
import java.time.temporal.ChronoUnit
import java.util.UUID

/** El largo máximo del comentario en pantalla (el de la web). El servidor admite más; aquí se pide menos. */
internal const val MAX_REVIEW_COMMENT = 400

/**
 * Pasados estos días desde la entrega, la pregunta ya no sale sola; «Calificar» queda en el detalle hasta que cierre la
 * ventana del servidor (21 días). Constante de la app por ahora: pasarla a `app_settings` es un cambio aditivo de API.
 */
internal const val REVIEW_PROMPT_MAX_AGE_DAYS = 3L

/** En el Inicio la pregunta espera a que la lista esté cargada y este rato más: no apenas se abre la app. */
internal const val REVIEW_PROMPT_DELAY_MS = 800L

/** Cuánto se ve el «¡Gracias!» antes de cerrarse solo. */
internal const val REVIEW_THANKS_MS = 1600L

private val LIMA: ZoneId = ZoneId.of("America/Lima")

internal const val MIN_RATING = 1
internal const val MAX_RATING = 5

internal data class ReviewTagUi(
    val id: String,
    val label: String,
)

/** El pedido por el que se pregunta «¿cómo estuvo?». */
internal data class PendingReviewUi(
    val orderId: UUID,
    val businessName: String,
    val logoUrl: String?,
    val deliveredAt: Instant,
    /** Días de calendario (hora de Lima) entre la entrega y el momento de cargar: 0 = hoy, 1 = ayer. */
    val daysAgo: Int,
    val tags: List<ReviewTagUi>,
)

/** Qué se ve: nada, la pregunta de las cinco estrellas, el detalle con comentario o el agradecimiento. */
internal enum class ReviewStep { Hidden, Prompt, Form, Thanks }

/** Lo que falló al enviar. [detail] es el del servidor, si lo explicó; si no, la pantalla dice el texto genérico. */
internal data class ReviewSubmitError(
    val detail: String?,
)

internal data class ReviewUiState(
    val pending: PendingReviewUi? = null,
    val step: ReviewStep = ReviewStep.Hidden,
    val rating: Int = 0,
    val selectedTags: Set<String> = emptySet(),
    val comment: String = "",
    val submitting: Boolean = false,
    val error: ReviewSubmitError? = null,
    /** El detalle se abrió con «Calificar»: cerrarlo no cuenta como «Ahora no» ni avisa al servidor. */
    val openedByUser: Boolean = false,
) {
    val canSubmit: Boolean get() = pending != null && !submitting && rating in MIN_RATING..MAX_RATING
}

internal fun GetCustomerPendingReview200ResponseData.toUi(clock: Clock = Clock.systemUTC()): PendingReviewUi {
    // Una fecha ilegible cuenta como «muy vieja»: la pregunta no sale sola, pero «Calificar» sigue en el detalle.
    val delivered =
        try {
            OffsetDateTime.parse(deliveredAt).toInstant()
        } catch (_: DateTimeParseException) {
            Instant.EPOCH
        }
    return PendingReviewUi(
        orderId = orderId,
        businessName = businessName,
        logoUrl = businessLogoUrl,
        deliveredAt = delivered,
        daysAgo = daysBetweenInLima(delivered, clock.instant()),
        tags = tags.map { ReviewTagUi(it.id, it.label) },
    )
}

/** Los días de calendario de Lima entre [from] y [to]; nunca negativo. */
internal fun daysBetweenInLima(
    from: Instant,
    to: Instant,
): Int {
    val start: LocalDate = from.atZone(LIMA).toLocalDate()
    val end: LocalDate = to.atZone(LIMA).toLocalDate()
    return ChronoUnit.DAYS
        .between(start, end)
        .coerceAtLeast(0)
        .toInt()
}

/** ¿La entrega es lo bastante reciente como para preguntar sola? Hasta [REVIEW_PROMPT_MAX_AGE_DAYS] días. */
internal fun isFreshForPrompt(
    deliveredAt: Instant,
    now: Instant,
): Boolean = Duration.between(deliveredAt, now) <= Duration.ofDays(REVIEW_PROMPT_MAX_AGE_DAYS)

/** Lo que hacen las hojas; las pantallas lo cablean al [ReviewViewModel]. */
internal class ReviewActions(
    val onRating: (Int) -> Unit,
    val onTag: (String) -> Unit,
    val onComment: (String) -> Unit,
    val onSubmit: () -> Unit,
    val onDismiss: () -> Unit,
    val onCloseThanks: () -> Unit = {},
)
