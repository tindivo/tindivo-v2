package com.tindivo.customer.feature.catalog.business

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.tindivo.customer.R

/** La raya «—» de un precio que no se puede mostrar se lee «Precio no disponible» (CA-CRT-15, CA-CRT-16). */
@Composable
internal fun Modifier.priceUnavailableLabel(unavailable: Boolean): Modifier {
    if (!unavailable) return this
    val label = stringResource(R.string.cart_price_unavailable_a11y)
    return semantics { contentDescription = label }
}
