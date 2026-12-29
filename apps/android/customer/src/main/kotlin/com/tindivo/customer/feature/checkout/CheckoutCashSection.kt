package com.tindivo.customer.feature.checkout

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.TindivoBorder
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoRowSupport
import com.tindivo.core.designsystem.TindivoRowTitle
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.customer.R
import com.tindivo.customer.ui.fields.MoneyField
import java.math.BigDecimal

/** Etiqueta de prueba del visto del billete elegido. */
internal const val CASH_CHIP_CHECK_TAG = "cash_chip_check"

/** «¿Con cuánto pagas?»: los montos rápidos de la cotización y «Otro». Las reglas salen de `payment.cash`. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CashSelector(
    total: BigDecimal,
    rules: CashRules,
    choice: CashChoice,
    onChoice: (CashChoice) -> Unit,
) {
    val check = checkCash(choice.payingWith(total), total, rules, exact = choice is CashChoice.Exact)
    Column(verticalArrangement = Arrangement.spacedBy(TindivoSpacing.tight)) {
        // El total ya está en el resumen y en el botón: aquí solo se pregunta.
        TindivoRowTitle(stringResource(R.string.checkout_cash_question))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.tight),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.tight),
            maxItemsInEachRow = 2,
            modifier = Modifier.fillMaxWidth().selectableGroup(),
        ) {
            val tile = Modifier.weight(1f).fillMaxRowHeight()
            cashChips(total, rules).forEach { chip -> CashChipView(chip, total, choice, onChoice, tile) }
            CashTile(
                title = stringResource(R.string.checkout_cash_other),
                support = null,
                selected = choice is CashChoice.Other,
                onClick = { onChoice(if (choice is CashChoice.Other) choice else CashChoice.Other("")) },
                modifier = tile,
            )
        }
        if (choice is CashChoice.Other) {
            val focus = LocalFocusManager.current
            MoneyField(
                value = choice.text,
                onValueChange = { onChoice(CashChoice.Other(it)) },
                label = stringResource(R.string.checkout_cash_input),
                valid = check is CashCheck.Ok,
                onImeAction = { focus.clearFocus() },
                autoFocus = true,
            )
        }
        CashFeedback(choice, check, total, rules)
    }
}

@Composable
private fun CashChipView(
    chip: CashChip,
    total: BigDecimal,
    choice: CashChoice,
    onChoice: (CashChoice) -> Unit,
    modifier: Modifier,
) {
    val selected =
        if (chip.exact) {
            choice == CashChoice.Exact
        } else {
            choice is CashChoice.Bill && choice.amount.compareTo(chip.amount) == 0
        }
    val sub =
        when {
            chip.exact -> stringResource(R.string.checkout_cash_no_change)
            !chip.enabled -> stringResource(R.string.checkout_cash_no_change_today)
            else -> stringResource(R.string.checkout_cash_change, (chip.amount - total).soles())
        }
    CashTile(
        title = if (chip.exact) stringResource(R.string.checkout_cash_exact) else chip.amount.soles(),
        support = sub,
        selected = selected,
        enabled = chip.enabled,
        onClick = { onChoice(if (chip.exact) CashChoice.Exact else CashChoice.Bill(chip.amount)) },
        modifier = modifier,
    )
}

/**
 * Un monto de «¿Con cuánto pagas?»: todas las baldosas del mismo tamaño, de dos en dos. La elegida va sobre crema, con
 * borde y visto naranjas, como el resto de lo elegido; la que no se puede elegir queda apagada.
 */
@Composable
private fun CashTile(
    title: String,
    support: String?,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val scheme = MaterialTheme.colorScheme
    val shape = MaterialTheme.shapes.medium
    Row(
        modifier =
            modifier
                .heightIn(min = TILE_HEIGHT)
                .clip(shape)
                .background(if (selected) scheme.primaryContainer else scheme.surfaceContainerLowest)
                .border(if (selected) TindivoBorder.selected else TindivoBorder.subtle, shape)
                .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
                .padding(horizontal = TindivoSpacing.item, vertical = TindivoSpacing.tight),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            TindivoRowTitle(text = title, color = if (enabled) scheme.onSurface else TindivoColors.textMuted)
            support?.let { TindivoRowSupport(text = it, color = TindivoColors.textMuted) }
        }
        if (selected) {
            Icon(
                TindivoIcons.Check,
                contentDescription = null,
                tint = scheme.primary,
                modifier = Modifier.size(20.dp).testTag(CASH_CHIP_CHECK_TAG),
            )
        }
    }
}

private val TILE_HEIGHT = 60.dp

@Composable
private fun CashFeedback(
    choice: CashChoice,
    check: CashCheck,
    total: BigDecimal,
    rules: CashRules,
) {
    val problem = check.problem(total)
    when {
        choice == CashChoice.None -> {
            Text(
                text = stringResource(R.string.checkout_cash_can_pay_up_to, maxDeclarable(total, rules).soles()),
                style = MaterialTheme.typography.bodyMedium,
            )
        }

        problem != null -> {
            Text(text = problem, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
        }

        check is CashCheck.Ok -> {
            Text(text = okText(check, rules), style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun okText(
    check: CashCheck.Ok,
    rules: CashRules,
): String =
    when {
        check.change.signum() > 0 -> stringResource(R.string.checkout_cash_ok_change, check.change.soles())
        rules.maxChange.signum() == 0 -> stringResource(R.string.checkout_cash_ok_no_change_tonight)
        else -> stringResource(R.string.checkout_cash_ok_exact)
    }
