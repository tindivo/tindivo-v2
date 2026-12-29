package com.tindivo.customer.feature.checkout

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.core.designsystem.TindivoItemRow
import com.tindivo.core.designsystem.TindivoRowDivider
import com.tindivo.core.designsystem.TindivoRowSupport
import com.tindivo.core.designsystem.TindivoRowTitle
import com.tindivo.core.designsystem.TindivoSoftButton
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.customer.R

/** «Tu pedido»: la bolsa en un acordeón. Los importes por línea salen de la cotización, no de los precios de la carta. */
internal fun LazyListScope.bagSection(
    state: CheckoutUiState,
    onEditBag: () -> Unit,
) {
    item(key = BAG_ITEM_KEY) { BagCard(state, onEditBag) }
}

@Composable
private fun BagCard(
    state: CheckoutUiState,
    onEditBag: () -> Unit,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    val units = state.lines.sumOf { it.quantity }
    val hint = stringResource(if (open) R.string.checkout_bag_close else R.string.checkout_bag_open)
    TindivoCard(modifier = Modifier.fillMaxWidth()) {
        // Un solo botón de dos líneas, no dos filas de 48 dp: lo que se ahorra deja «¿Cómo pagas?» a la vista.
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .semantics { stateDescription = hint }
                    .clickable { open = !open }
                    .padding(horizontal = TindivoSpacing.screen, vertical = TindivoSpacing.item),
            horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                TindivoRowTitle(stringResource(R.string.checkout_bag_title))
                TindivoRowSupport(pluralStringResource(R.plurals.checkout_products, units, units))
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(
                    text =
                        state.quote
                            ?.subtotal
                            ?.soles()
                            .orEmpty(),
                    style = MaterialTheme.typography.bodyLarge,
                )
                // Se ve, pero TalkBack ya oye qué hace el botón por su estado.
                Text(
                    text = stringResource(if (open) R.string.checkout_bag_hide else R.string.checkout_bag_show),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = TindivoColors.brandText,
                    modifier = Modifier.clearAndSetSemantics {},
                )
            }
        }
        if (open) {
            TindivoRowDivider()
            Column(
                modifier = Modifier.padding(TindivoSpacing.screen),
                verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
            ) {
                state.lines.forEachIndexed { index, line ->
                    BagLine(
                        line = line,
                        total =
                            state.quote
                                ?.lineTotals
                                ?.getOrNull(index)
                                ?.soles(),
                    )
                }
                TindivoSoftButton(text = stringResource(R.string.checkout_bag_edit), onClick = onEditBag)
            }
        }
    }
}

@Composable
private fun BagLine(
    line: BagLineUi,
    total: String?,
) {
    TindivoItemRow(
        quantity = line.quantity,
        name = line.name,
        amount = total,
        details = line.options + listOfNotNull(line.note?.let { stringResource(R.string.cart_line_note, it) }),
    )
}
