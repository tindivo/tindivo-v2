package com.tindivo.customer.feature.orders

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.customer.R

/** Lo que el cliente le dice al cocinero al recoger: el número del pedido y, si se conoce, su nombre. */
internal data class PickupSayIt(
    val shortId: String,
    val name: String?,
)

/**
 * «Dilo al recoger» solo existe con la bolsa lista en el mostrador de un pedido de recojo (`ready_for_pickup`): ni en
 * delivery ni en ningún otro estado. [customerName] es el nombre del perfil de la sesión; en blanco o ausente, solo
 * queda el número.
 */
internal fun pickupSayItOf(
    order: OrderDetailUi,
    customerName: String?,
): PickupSayIt? =
    if (order.isPickup &&
        order.etaStage == EtaStage.ReadyForPickup &&
        order.headline == OrderHeadline.Progress(OrderHero.ReadyForPickup)
    ) {
        PickupSayIt(shortId = order.shortId, name = customerName?.trim()?.takeIf { it.isNotEmpty() })
    } else {
        null
    }

/** El código tal como lo lee TalkBack: carácter a carácter, para que «ABCD2345» no sea una palabra inventada. */
internal fun spokenCode(shortId: String): String = "T D V, " + shortId.toList().joinToString(" ")

/** El número del pedido y el nombre, grandes, para decírselos al cocinero (recojo listo). */
@Composable
internal fun PickupSayItCard(sayIt: PickupSayIt) {
    TindivoCard(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = stringResource(R.string.pickup_say_it_title),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            val spoken = stringResource(R.string.pickup_say_it_number_desc, spokenCode(sayIt.shortId))
            Text(
                text = stringResource(R.string.order_short_id, sayIt.shortId),
                style = MaterialTheme.typography.displayMedium,
                color = MaterialTheme.colorScheme.primary,
                textAlign = TextAlign.Center,
                modifier = Modifier.semantics { contentDescription = spoken },
            )
            sayIt.name?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}
