package com.tindivo.customer.feature.orders

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.NoticeTone
import com.tindivo.core.designsystem.SoftTone
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoNotice
import com.tindivo.core.designsystem.TindivoPrimaryButton
import com.tindivo.core.designsystem.TindivoSecondaryButton
import com.tindivo.core.designsystem.TindivoSoftButton
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.core.designsystem.TindivoTextButton
import com.tindivo.customer.R

/** Lo que la pantalla le pide a [CancelOrderViewModel]. */
internal data class CancelActions(
    val askToConfirm: () -> Unit = {},
    val dismiss: () -> Unit = {},
    val confirm: () -> Unit = {},
)

/** La sección «Cancelar» del detalle: lo que se ve y qué hace. */
internal data class CancelSection(
    val state: CancelUiState = CancelUiState(),
    val actions: CancelActions = CancelActions(),
)

/**
 * Cancelar, justo debajo de la tarjeta del estado: un botón pequeño en rojo suave y hasta cuándo se puede, sin tarjeta.
 * Con [CancelOffer.ViaSupport] no hay botón: hubo dinero de por medio y se cancela escribiendo a soporte.
 */
@Composable
internal fun CancelRow(
    offer: CancelOffer,
    section: CancelSection,
    supportLink: String?,
    onOpenLink: (String) -> Unit,
) {
    when (offer) {
        CancelOffer.None -> {
            Unit
        }

        CancelOffer.ViaSupport -> {
            CancelColumn {
                CancelNote(stringResource(R.string.order_cancel_via_support))
                SupportLink(link = supportLink, onOpenLink = onOpenLink)
            }
        }

        CancelOffer.PayOnDelivery, CancelOffer.Prepaid -> {
            CancelColumn {
                TindivoSoftButton(
                    text = stringResource(R.string.order_cancel_action),
                    onClick = section.actions.askToConfirm,
                    enabled = !section.state.cancelling && !section.state.settled,
                    tone = SoftTone.Danger,
                )
                CancelNote(stringResource(R.string.order_cancel_row_sub))
            }
            if (section.state.confirming) CancelDialog(offer = offer, section = section)
        }
    }
}

@Composable
private fun CancelColumn(content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.hairline),
        horizontalAlignment = Alignment.CenterHorizontally,
        content = content,
    )
}

@Composable
private fun CancelNote(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
}

/** «¿Cancelar tu pedido?». El aviso de dinero depende del método: el prepago aún no ha pagado nada. */
@Composable
private fun CancelDialog(
    offer: CancelOffer,
    section: CancelSection,
) {
    val cancelling = section.state.cancelling
    AlertDialog(
        onDismissRequest = section.actions.dismiss,
        title = { Text(stringResource(R.string.order_cancel_dialog_title)) },
        text = {
            Text(
                stringResource(
                    if (offer == CancelOffer.Prepaid) {
                        R.string.order_cancel_dialog_body_prepaid
                    } else {
                        R.string.order_cancel_dialog_body_on_delivery
                    },
                ),
            )
        },
        confirmButton = {
            val label = if (cancelling) R.string.order_cancel_confirming else R.string.order_cancel_confirm
            TindivoTextButton(
                text = stringResource(label),
                onClick = section.actions.confirm,
                enabled = !cancelling,
                destructive = true,
            )
        },
        dismissButton = {
            TindivoTextButton(
                text = stringResource(R.string.order_cancel_keep),
                onClick = section.actions.dismiss,
                enabled = !cancelling,
            )
        },
    )
}

/** El panel crema de la tarjeta de un pedido cancelado. Aún sin ilustración propia: un ícono neutro. */
@Composable
private fun CancelledPanel() {
    Box(
        modifier = Modifier.fillMaxWidth().height(120.dp).background(CancelledPanelCream),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier.size(64.dp).background(Color.White, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                TindivoIcons.Close,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onErrorContainer,
                modifier = Modifier.size(32.dp),
            )
        }
    }
}

/** El mismo crema del panel de las ilustraciones de [OrderArtPanel]. */
private val CancelledPanelCream = Color(color = 0xFFFEF5EB)

/** Lo que salió mal al cancelar; el detalle ya se está volviendo a consultar. */
@Composable
internal fun CancelProblemText(problem: CancelProblem) {
    val text =
        when (problem) {
            CancelProblem.Offline -> stringResource(R.string.error_network)
            is CancelProblem.NotCancellable -> problem.detail ?: stringResource(R.string.order_cancel_not_cancellable)
            CancelProblem.Generic -> stringResource(R.string.order_cancel_failed)
        }
    TindivoNotice(text = text, tone = NoticeTone.Danger)
}

/** «Ayuda con este pedido»: abre WhatsApp de soporte con el pedido en el mensaje (CUS-SUP-006). */
@Composable
internal fun SupportLink(
    link: String?,
    onOpenLink: (String) -> Unit,
    @StringRes label: Int = R.string.order_help_with_order,
    flush: Boolean = false,
) {
    if (link == null) return
    TindivoTextButton(
        text = stringResource(label),
        onClick = { onOpenLink(link) },
        icon = TindivoIcons.Chat,
        flush = flush,
    )
}

/**
 * Un pedido cancelado, como `CancelledView` de la web: el motivo, «Volver al menú» y soporte. Un comprobante rechazado
 * del todo no se apela en la app (Jesús, 2026-11-10): el botón grande es escribir a soporte.
 */
@Composable
internal fun CancelledBody(
    order: OrderDetailUi,
    supportLink: String?,
    onOpenLink: (String) -> Unit,
    onBackToMenu: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(top = TindivoSpacing.tight, bottom = TindivoSpacing.section),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // Mismo marco que los demás estados: tarjeta con su panel crema y, debajo, el titular.
        TindivoCard(modifier = Modifier.fillMaxWidth().padding(bottom = TindivoSpacing.tight)) {
            CancelledPanel()
            Column(modifier = Modifier.padding(TindivoSpacing.screen)) { OrderHeadlineBlock(headline = order.headline) }
        }
        val backToMenu = stringResource(R.string.order_back_to_menu)
        if (order.appealViaSupport && supportLink != null) {
            TindivoPrimaryButton(
                text = stringResource(R.string.order_support_whatsapp),
                onClick = { onOpenLink(supportLink) },
            )
            TindivoSecondaryButton(text = backToMenu, onClick = onBackToMenu)
        } else {
            TindivoPrimaryButton(text = backToMenu, onClick = onBackToMenu)
        }
        if (!order.appealViaSupport) {
            // Cancelado por no pagar a tiempo: quien ya transfirió tiene que escribir, no pagar otro pedido.
            val unpaid = (order.headline as? OrderHeadline.Cancelled)?.copy == CancelCopy.PrepayTimeout
            SupportLink(
                link = supportLink,
                onOpenLink = onOpenLink,
                label = if (unpaid) R.string.prepay_expired_paid_help else R.string.order_help_with_order,
            )
        }
    }
}
