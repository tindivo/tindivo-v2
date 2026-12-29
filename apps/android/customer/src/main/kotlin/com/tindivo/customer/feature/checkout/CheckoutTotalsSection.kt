package com.tindivo.customer.feature.checkout

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import com.tindivo.core.designsystem.TindivoAmountRow
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoRowSupport
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.customer.R

/** Subtotal, delivery y total: todo viene de la cotización del servidor; la app no suma nada. */
internal fun LazyListScope.totalsSection(state: CheckoutUiState) {
    item(key = TOTALS_ITEM_KEY) {
        val quote = state.quote
        TindivoCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.padding(TindivoSpacing.screen),
                verticalArrangement = Arrangement.spacedBy(TindivoSpacing.tight),
            ) {
                if (quote == null) {
                    TindivoRowSupport(stringResource(R.string.checkout_totals_loading))
                } else {
                    TotalsRows(quote = quote, pickup = state.isPickup)
                }
            }
        }
    }
}

@Composable
private fun TotalsRows(
    quote: QuoteView,
    pickup: Boolean,
) {
    TindivoAmountRow(stringResource(R.string.checkout_totals_subtotal), quote.subtotal.soles())
    val far = if (quote.far && !pickup) " " + stringResource(R.string.checkout_totals_far) else ""
    val free = quote.freeDelivery && !pickup
    TindivoAmountRow(
        label = stringResource(R.string.checkout_totals_delivery) + far,
        amount = if (free) stringResource(R.string.checkout_totals_free) else quote.deliveryFee.soles(),
        // La tarifa que no se cobra va tachada, antes de «Gratis».
        struckAmount = quote.nominalDeliveryFee.soles().takeIf { free },
    )
    if (free) {
        val promo = if (quote.freeReason == "dish") R.string.checkout_promo_dish else R.string.checkout_promo_launch
        TindivoRowSupport(stringResource(promo))
    }
    HorizontalDivider(
        modifier = Modifier.padding(vertical = TindivoSpacing.hairline),
        color = MaterialTheme.colorScheme.outlineVariant,
    )
    TindivoAmountRow(stringResource(R.string.checkout_totals_total), quote.total.soles(), total = true)
}
