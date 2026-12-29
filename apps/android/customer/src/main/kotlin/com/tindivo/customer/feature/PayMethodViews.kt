package com.tindivo.customer.feature

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.tindivo.customer.R

/**
 * El dibujo de cada medio (tablero «Checkout»): el billete para efectivo y los logos de Yape y Plin para lo que se paga
 * con el celular. Decorativo: el título ya nombra el medio. Apagado, a media opacidad.
 */
@Composable
internal fun PayArt(
    method: PayMethod,
    enabled: Boolean = true,
) {
    val alpha = if (enabled) 1f else DISABLED_ALPHA
    if (method == PayMethod.Cash) {
        Image(
            bitmap = ImageBitmap.imageResource(R.drawable.img_pay_cash),
            contentDescription = null,
            alpha = alpha,
            modifier = Modifier.size(40.dp),
        )
        return
    }
    Row(modifier = Modifier.width(40.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        listOf(R.drawable.img_pay_yape, R.drawable.img_pay_plin).forEach {
            Image(
                bitmap = ImageBitmap.imageResource(it),
                contentDescription = null,
                alpha = alpha,
                modifier = Modifier.size(19.dp).clip(RoundedCornerShape(5.dp)),
            )
        }
    }
}

private const val DISABLED_ALPHA = 0.5f

@Composable
internal fun payTitle(method: PayMethod): String =
    stringResource(
        when (method) {
            PayMethod.Cash -> R.string.checkout_pay_cash
            PayMethod.Yape -> R.string.checkout_pay_yape
            PayMethod.Prepaid -> R.string.checkout_pay_prepaid
        },
    )
