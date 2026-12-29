package com.tindivo.customer.feature.checkout

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import com.tindivo.core.designsystem.NoticeTone
import com.tindivo.core.designsystem.TindivoAmountButton
import com.tindivo.core.designsystem.TindivoBottomBar
import com.tindivo.core.designsystem.TindivoNotice
import com.tindivo.core.designsystem.TindivoPrimaryButton
import com.tindivo.customer.R
import com.tindivo.customer.feature.PayMethod

/**
 * La barra fija: el aviso (si hay), el botón que dice qué falta o «Confirmar pedido · total» y una línea de apoyo.
 * Mientras se envía el botón sigue a la vista pero no responde: un segundo toque no crea un segundo pedido.
 */
@Composable
internal fun CheckoutBottomBar(
    state: CheckoutUiState,
    form: CheckoutFormActions,
    confirm: ConfirmWithLocation,
    openSheet: (CheckoutSheet) -> Unit,
    goToPayment: () -> Unit,
) {
    val cta = state.cta
    TindivoBottomBar {
        state.message?.let { TindivoNotice(text = it.text(), tone = NoticeTone.Danger) }
        // Todo recojo es prepago y no se devuelve si no pasa (DECISIONS §0224): se ve junto al botón, no se confirma sin verlo.
        if (state.isPickup) {
            BarLine(stringResource(R.string.checkout_pickup_policy), Modifier.testTag(PICKUP_POLICY_BAR_TAG))
        }
        val onClick = { onCta(cta, state.selectedAddressId, confirm.onClick, form, openSheet, goToPayment) }
        confirm.reason?.takeIf { state.canConfirmOnceQuoted }?.let { ConfirmLocationReason(it) }
        if (cta is Cta.Ready) {
            TindivoAmountButton(
                text = stringResource(R.string.checkout_cta_confirm_short),
                amount = cta.total.soles(),
                description = cta.label(),
                onClick = onClick,
            )
        } else {
            TindivoPrimaryButton(
                text = cta.label(),
                onClick = onClick,
                enabled = cta != Cta.Sending && cta != Cta.Locating,
            )
        }
        supportLine(state)?.let { BarLine(it) }
    }
}

/** Una línea de apoyo de la barra: 13/18, centrada con el botón. */
@Composable
private fun BarLine(
    text: String,
    modifier: Modifier = Modifier,
) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        modifier = modifier.fillMaxWidth(),
    )
}

/** Lo que falta se resuelve en su hoja ([sheet]); el resto del botón confirma o vuelve a cotizar. */
private fun onCta(
    cta: Cta,
    selectedAddressId: String?,
    confirm: () -> Unit,
    form: CheckoutFormActions,
    openSheet: (CheckoutSheet) -> Unit,
    goToPayment: () -> Unit,
) {
    val sheet = cta.sheet(selectedAddressId)
    when {
        cta.canConfirm -> confirm()
        cta.goesToPayment -> goToPayment()
        sheet != null -> openSheet(sheet)
        cta == Cta.QuoteProblem -> form.onRetryQuote()
    }
}

/**
 * La línea bajo el botón: el envío y el medio de pago («Incluye S/ 4.00 de envío · Yape o Plin al recibir»), para que
 * el importe del botón no quede sin explicación. El envío sale de la cotización tal como la dio el servidor; sin
 * cotización (o en recojo) se dice solo el pago. Con un método puesto, propuesto o elegido, su nombre sale SIEMPRE: nada
 * se confirma sin que se lea junto al botón, y por eso el `when` no tiene `else` (Jesús, 2026-12-26).
 */
@Composable
private fun supportLine(state: CheckoutUiState): String? {
    val quote = state.quote
    val pay =
        when (state.pay) {
            PayMethod.Prepaid -> stringResource(R.string.checkout_sub_pay_prepaid)
            PayMethod.Cash -> stringResource(R.string.checkout_sub_pay_cash)
            PayMethod.Yape -> stringResource(R.string.checkout_sub_pay_yape)
            null -> null
        }
    val shipping =
        when {
            state.isPickup || quote == null -> null
            quote.freeDelivery -> stringResource(R.string.checkout_sub_shipping_free)
            else -> stringResource(R.string.checkout_sub_shipping, quote.deliveryFee.soles())
        }
    return when {
        state.sending -> stringResource(R.string.checkout_cta_do_not_close)
        pay == null -> null
        shipping == null -> pay
        else -> stringResource(R.string.checkout_sub_join, shipping, pay)
    }
}

internal const val PICKUP_POLICY_BAR_TAG = "pickup-policy-bar"
