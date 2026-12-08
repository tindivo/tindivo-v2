package com.tindivo.customer.feature.reviews

import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil3.compose.AsyncImage
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.customer.R
import com.tindivo.customer.ui.BusinessMonogram
import kotlinx.coroutines.delay

private const val STEP_MS = 200
private val DIALOG_MAX_WIDTH = 400.dp
private val LOGO_SIZE = 56.dp
private val STAR_TOUCH = 48.dp
private val STAR_ICON = 36.dp

/** La calificación: un diálogo centrado con tres pasos (pregunta, detalle, gracias). Nada de hojas ni de tocar fuera. */
@Composable
internal fun ReviewDialog(
    state: ReviewUiState,
    actions: ReviewActions,
) {
    val pending = state.pending
    if (pending == null || state.step == ReviewStep.Hidden) return
    Dialog(
        onDismissRequest = actions.onDismiss,
        // Tocar fuera no descarta; «atrás» equivale a «Ahora no», salvo mientras envía.
        properties =
            DialogProperties(
                usePlatformDefaultWidth = false,
                dismissOnClickOutside = false,
                dismissOnBackPress = !state.submitting,
            ),
    ) {
        Surface(
            shape = MaterialTheme.shapes.extraLarge,
            color = MaterialTheme.colorScheme.surface,
            modifier =
                Modifier
                    .padding(horizontal = 24.dp)
                    .widthIn(max = DIALOG_MAX_WIDTH)
                    .fillMaxWidth()
                    .animateContentSize(tween(STEP_MS)),
        ) {
            AnimatedContent(
                targetState = state.step,
                transitionSpec = { fadeIn(tween(STEP_MS)) togetherWith fadeOut(tween(STEP_MS)) },
                label = "review-step",
            ) { step ->
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()).imePadding().padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    when (step) {
                        ReviewStep.Prompt -> PromptStep(pending = pending, actions = actions)
                        ReviewStep.Thanks -> ThanksStep(pending = pending, actions = actions)
                        else -> FormStep(state = state, pending = pending, actions = actions)
                    }
                }
            }
        }
    }
}

@Composable
private fun PromptStep(
    pending: PendingReviewUi,
    actions: ReviewActions,
) {
    BusinessLogoCircle(pending)
    Text(
        text = stringResource(R.string.review_prompt_title),
        style = MaterialTheme.typography.titleLarge,
        textAlign = TextAlign.Center,
        modifier = Modifier.semantics { heading() },
    )
    Text(
        text = whenText(pending),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
    RatingBlock(title = null, rating = 0, enabled = true, onRating = actions.onRating)
    Text(
        text = stringResource(R.string.review_prompt_hint),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    TextButton(onClick = actions.onDismiss, modifier = Modifier.heightIn(min = 48.dp)) {
        Text(text = stringResource(R.string.review_not_now))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FormStep(
    state: ReviewUiState,
    pending: PendingReviewUi,
    actions: ReviewActions,
) {
    Text(
        text = stringResource(R.string.review_form_title, pending.businessName),
        style = MaterialTheme.typography.titleLarge,
        textAlign = TextAlign.Center,
        modifier = Modifier.semantics { heading() },
    )
    RatingBlock(title = null, rating = state.rating, enabled = !state.submitting, onRating = actions.onRating)
    ratingLabel(state.rating)?.let { label ->
        Text(
            text = stringResource(label),
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
    if (pending.tags.isNotEmpty()) {
        Text(
            text = stringResource(R.string.review_tags_title),
            style = MaterialTheme.typography.titleSmall,
            modifier = Modifier.fillMaxWidth(),
        )
        FlowRow(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            pending.tags.forEach { tag ->
                FilterChip(
                    selected = tag.id in state.selectedTags,
                    onClick = { actions.onTag(tag.id) },
                    enabled = !state.submitting,
                    label = { Text(text = tag.label) },
                )
            }
        }
    }
    CommentSection(state = state, onComment = actions.onComment)
    Text(
        text = stringResource(R.string.review_privacy, pending.businessName),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth(),
    )
    if (state.error != null) {
        Text(
            text = state.error.detail ?: stringResource(R.string.review_send_error),
            color = MaterialTheme.colorScheme.error,
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Assertive },
        )
    }
    Button(
        onClick = actions.onSubmit,
        enabled = state.canSubmit,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
    ) {
        Text(text = stringResource(if (state.submitting) R.string.review_sending else R.string.review_send))
    }
    TextButton(
        onClick = actions.onDismiss,
        enabled = !state.submitting,
        modifier = Modifier.heightIn(min = 48.dp),
    ) {
        Text(text = stringResource(if (state.openedByUser) R.string.review_close else R.string.review_not_now))
    }
}

/** El comentario va plegado: un botón lo abre, para que el diálogo no parezca un formulario. */
@Composable
private fun CommentSection(
    state: ReviewUiState,
    onComment: (String) -> Unit,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    if (!open && state.comment.isEmpty()) {
        TextButton(
            onClick = { open = true },
            enabled = !state.submitting,
            modifier = Modifier.heightIn(min = 48.dp),
        ) {
            Text(text = stringResource(R.string.review_comment_add))
        }
        return
    }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (state.comment.isEmpty()) focus.requestFocus() }
    OutlinedTextField(
        value = state.comment,
        onValueChange = onComment,
        enabled = !state.submitting,
        label = { Text(text = stringResource(R.string.review_comment_label)) },
        placeholder = { Text(text = stringResource(R.string.review_comment_placeholder)) },
        supportingText = {
            Text(text = stringResource(R.string.review_comment_count, state.comment.length, MAX_REVIEW_COMMENT))
        },
        minLines = 2,
        maxLines = 4,
        modifier = Modifier.fillMaxWidth().focusRequester(focus),
    )
}

@Composable
private fun ThanksStep(
    pending: PendingReviewUi,
    actions: ReviewActions,
) {
    val close = rememberUpdatedState(actions.onCloseThanks)
    LaunchedEffect(Unit) {
        delay(REVIEW_THANKS_MS)
        close.value()
    }
    Box(
        modifier = Modifier.size(LOGO_SIZE).clip(CircleShape).background(MaterialTheme.colorScheme.tertiaryContainer),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = TindivoIcons.Check,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onTertiaryContainer,
            modifier = Modifier.size(32.dp),
        )
    }
    Text(
        text = stringResource(R.string.review_thanks_title),
        style = MaterialTheme.typography.titleLarge,
        modifier =
            Modifier.semantics {
                heading()
                liveRegion = LiveRegionMode.Polite
            },
    )
    Text(
        text = stringResource(R.string.review_thanks_body, pending.businessName),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
    TextButton(onClick = actions.onCloseThanks, modifier = Modifier.heightIn(min = 48.dp)) {
        Text(text = stringResource(R.string.review_close))
    }
}

/** El logo del negocio en un círculo; sin logo, el monograma del negocio. */
@Composable
private fun BusinessLogoCircle(pending: PendingReviewUi) {
    Box(
        modifier = Modifier.size(LOGO_SIZE).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer),
        contentAlignment = Alignment.Center,
    ) {
        // El monograma queda debajo: cubre la carga y el fallo del logo, como en la cabecera del negocio.
        BusinessMonogram(
            name = pending.businessName,
            accent = null,
            closed = false,
            modifier = Modifier.size(LOGO_SIZE),
            textStyle = MaterialTheme.typography.titleLarge,
        )
        if (pending.logoUrl != null) {
            // Decorativo: el nombre del negocio está en la línea de abajo.
            AsyncImage(
                model = pending.logoUrl,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.size(LOGO_SIZE),
            )
        }
    }
}

@Composable
private fun whenText(pending: PendingReviewUi): String =
    when (pending.daysAgo) {
        0 -> {
            stringResource(R.string.review_prompt_when_today, pending.businessName)
        }

        1 -> {
            stringResource(R.string.review_prompt_when_yesterday, pending.businessName)
        }

        else -> {
            pluralStringResource(
                R.plurals.review_prompt_when_days,
                pending.daysAgo,
                pending.businessName,
                pending.daysAgo,
            )
        }
    }

/**
 * Las cinco estrellas con su título opcional. Hoy se usa una vez, sin título; la nota del reparto será un segundo
 * bloque con el suyo («¿Y el reparto?») sin tocar este.
 */
@Composable
internal fun RatingBlock(
    title: String?,
    rating: Int,
    enabled: Boolean,
    onRating: (Int) -> Unit,
) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        if (title != null) {
            Text(text = title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (value in MIN_RATING..MAX_RATING) {
                val label = pluralStringResource(R.plurals.review_star_description, value, value)
                val filled = value <= rating
                Box(
                    modifier =
                        Modifier
                            .size(STAR_TOUCH)
                            .clip(CircleShape)
                            .semantics {
                                contentDescription = label
                                selected = value == rating
                            }.clickable(enabled = enabled, role = Role.Button) { onRating(value) },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = if (filled) TindivoIcons.Star else TindivoIcons.StarBorder,
                        contentDescription = null,
                        tint = if (filled) TindivoColors.brand else MaterialTheme.colorScheme.outline,
                        modifier = Modifier.size(STAR_ICON),
                    )
                }
            }
        }
    }
}

private val RATING_LABELS =
    listOf(
        R.string.review_rating_1,
        R.string.review_rating_2,
        R.string.review_rating_3,
        R.string.review_rating_4,
        R.string.review_rating_5,
    )

/** El texto de la nota puesta (Muy mal…Excelente); sin nota no hay texto. */
@StringRes
private fun ratingLabel(rating: Int): Int? = RATING_LABELS.getOrNull(rating - 1)
