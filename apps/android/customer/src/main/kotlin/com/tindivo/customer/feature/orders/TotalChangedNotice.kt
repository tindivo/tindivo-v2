package com.tindivo.customer.feature.orders

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.tindivo.customer.R

/**
 * El pedido recién creado nació con un total distinto del confirmado (CUS-CHK-030, un servidor que ignora
 * `expectedTotal`). [total] es el del pedido que se está viendo, el del servidor: nunca contradice el que se paga
 * debajo. Va dentro del contenido, no encima: no tapa el plazo ni cómo pagar. Se anuncia solo.
 */
@Composable
internal fun TotalChangedNotice(total: String) {
    Surface(
        color = MaterialTheme.colorScheme.secondaryContainer,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            text = stringResource(R.string.order_total_changed, total),
            style = MaterialTheme.typography.bodyLarge,
            modifier = Modifier.padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
}
