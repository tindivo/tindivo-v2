package com.tindivo.customer.feature.checkout

import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoChoiceRow
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoRowDivider
import com.tindivo.core.designsystem.TindivoRowSupport
import com.tindivo.core.designsystem.TindivoRowTitle
import com.tindivo.core.designsystem.TindivoSectionTitle
import com.tindivo.core.designsystem.TindivoSoftButton
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.customer.R
import com.tindivo.customer.feature.PayArt
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.feature.payTitle
import com.tindivo.customer.support.SupportViewModel
import com.tindivo.customer.support.accountErrorHelpLink
import com.tindivo.customer.support.openSafely
import com.tindivo.customer.ui.NumberedStep

/**
 * «¿Cómo pagas?»: dos filas como máximo, Efectivo y Yape o Plin, sin grupos (CUS-CHK-024). [explainLocation]: aún falta
 * pedir la ubicación para pagar al recibir, y al final se dice para qué es.
 */
internal fun LazyListScope.paymentSection(
    state: CheckoutUiState,
    form: CheckoutFormActions,
    titleFocus: FocusRequester = FocusRequester(),
    explainLocation: Boolean = false,
) {
    item(key = PAYMENT_ITEM_KEY) {
        Column(verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item)) {
            TindivoSectionTitle(
                text = stringResource(R.string.checkout_pay_title),
                modifier = Modifier.focusRequester(titleFocus).focusable(),
            )
            val quote = state.quote
            if (quote == null) {
                TindivoRowSupport(stringResource(R.string.checkout_totals_loading))
            } else {
                PayCard(state, quote, form)
                // Todo recojo es prepago y el dinero no se devuelve si no pasa (DECISIONS §0224): se dice antes de pagar.
                if (state.isPickup) TindivoRowSupport(stringResource(R.string.checkout_pickup_policy))
                if (quote.options.any { it.unavailableReason == PREPAY_REQUIRED }) PrepayErrorHelp()
                if (explainLocation) LocationDetail()
            }
        }
    }
}

/**
 * Una sola tarjeta: las filas, que miden lo mismo elegidas o no, y debajo lo propio del método elegido. Al cambiar de
 * método las filas no se mueven.
 */
@Composable
private fun PayCard(
    state: CheckoutUiState,
    quote: QuoteView,
    form: CheckoutFormActions,
) {
    val rows = payRows(quote.options, state.pay)
    if (rows.isEmpty()) return
    TindivoCard(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.selectableGroup()) {
            rows.forEachIndexed { index, row ->
                if (index > 0) {
                    val besideSelected = state.pay == row.method || state.pay == rows[index - 1].method
                    TindivoRowDivider(visible = !besideSelected)
                }
                TindivoChoiceRow(
                    selected = state.pay == row.method,
                    enabled = row.available,
                    title = payTitle(row.method),
                    // En la fila solo va el motivo si no se puede; lo del método elegido va debajo (CA-CHK-P3).
                    support = if (row.available) null else unavailableText(row.unavailableReason, quote),
                    onClick = { form.onSelectPay(row.selects) },
                    leading = { PayArt(method = row.method, enabled = row.available) },
                )
            }
        }
        state.pay?.let { method ->
            TindivoRowDivider(visible = rows.last().method != method)
            Column(
                modifier = Modifier.padding(TindivoSpacing.screen),
                verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
            ) {
                TindivoRowSupport(payHint(method))
                val rules = quote.cash
                if (method == PayMethod.Cash && !state.isPickup && rules != null) {
                    CashSelector(total = quote.total, rules = rules, choice = state.cash, onChoice = form.onSelectCash)
                }
                if (method == PayMethod.Prepaid) PrepayExplainer(state.businessName)
            }
        }
    }
}

@Composable
private fun payHint(method: PayMethod): String =
    stringResource(
        when (method) {
            PayMethod.Cash -> R.string.checkout_pay_cash_hint
            PayMethod.Yape -> R.string.checkout_pay_yape_hint
            PayMethod.Prepaid -> R.string.checkout_pay_prepaid_hint
        },
    )

private const val PREPAY_REQUIRED = "prepay_required"

/**
 * El número de soporte ya resuelto. En la app va vacío y se lee del ViewModel de soporte; las pruebas de pantalla, que
 * no tienen Hilt, lo ponen aquí.
 */
internal val LocalSupportNumber = staticCompositionLocalOf<String?> { null }

/** «Si crees que hubo un error…» (CUS-SUP-005): el botón a WhatsApp de soporte, sin formulario de apelación. */
@Composable
private fun PrepayErrorHelp() {
    val number =
        LocalSupportNumber.current ?: hiltViewModel<SupportViewModel>().number.collectAsStateWithLifecycle().value
    val uriHandler = LocalUriHandler.current
    // La frase de CUS-SUP-005 va junto al botón: la fila de Efectivo ya dice que no se puede (CUS-CHK-023).
    Column {
        TindivoRowSupport(stringResource(R.string.support_error_phrase))
        TindivoSoftButton(
            text = stringResource(R.string.checkout_blocked_whatsapp),
            onClick = { uriHandler.openSafely(accountErrorHelpLink(number)) },
        )
    }
}

/**
 * Por qué una opción no está disponible. Solo el monto se explica: `prepay_required` no dice si fue por pedidos sin
 * recibir, un bloqueo a mano o una restricción que traía el número, así que no se atribuye nada (C2-003).
 */
@Composable
private fun unavailableText(
    reason: String?,
    quote: QuoteView,
): String =
    when (reason) {
        "exceeds_threshold" -> stringResource(R.string.checkout_pay_reason_threshold, quote.prepayThreshold.soles())
        else -> stringResource(R.string.checkout_pay_reason_other)
    }

@Composable
private fun PrepayExplainer(businessName: String) {
    var open by rememberSaveable { mutableStateOf(true) }
    Column(verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item)) {
        // El título no es una acción: va en el color del texto, con un chevron que dice que se pliega.
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = TindivoSpacing.touchTarget)
                    .clickable(role = Role.Button) { open = !open },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TindivoRowTitle(text = stringResource(R.string.checkout_prepay_how), modifier = Modifier.weight(1f))
            Icon(
                TindivoIcons.ExpandMore,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.rotate(if (open) EXPANDED_DEGREES else 0f),
            )
        }
        if (open) {
            listOf(
                R.string.checkout_prepay_step1,
                R.string.checkout_prepay_step2,
                R.string.checkout_prepay_step3,
            ).forEachIndexed { index, step ->
                NumberedStep(number = index + 1) {
                    Text(text = stringResource(step), style = MaterialTheme.typography.bodyLarge)
                }
            }
            TindivoRowSupport(stringResource(R.string.checkout_prepay_direct, businessName))
        }
    }
}

private const val EXPANDED_DEGREES = 180f
