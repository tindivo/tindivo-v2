package com.tindivo.customer.feature.orders

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.tindivo.core.designsystem.NoticeTone
import com.tindivo.core.designsystem.TindivoNotice
import com.tindivo.customer.R

/**
 * El pedido recién creado nació con un total distinto del confirmado (CUS-CHK-030, un servidor que ignora
 * `expectedTotal`). [total] es el del pedido que se está viendo, el del servidor: nunca contradice el que se paga
 * debajo. Va dentro del contenido, no encima: no tapa el plazo ni cómo pagar. Se anuncia solo.
 */
@Composable
internal fun TotalChangedNotice(total: String) {
    TindivoNotice(text = stringResource(R.string.order_total_changed, total), tone = NoticeTone.Warning)
}
