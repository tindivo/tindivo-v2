package com.tindivo.customer.feature.checkout

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.customer.R
import com.tindivo.customer.feature.PayMethod

/**
 * ¿De la ubicación depende que pueda pagar al recibir? Solo a esa persona se le dice que la comparta (Jesús,
 * 2026-12-27). Lo dice el servidor: a quien ya es de confianza la cotización no le trae `prepaid` junto a las opciones al
 * recibir, y si se lo trae porque los importes son dudosos, `GET /customer/payment-options` ya dijo que lo es
 * ([CheckoutUiState.previousPurchase]). Sin cotización no se sabe y no se dice nada. Es solo qué se explica
 * ([locationReason]): a quién se le pide el permiso lo dice [asksForLocation].
 */
internal fun CheckoutUiState.payDependsOnLocation(): Boolean =
    needsLocation() && !previousPurchase && quote?.options.orEmpty().any { it.method == PayMethod.Prepaid }

/** Qué se le explica a quien se le va a pedir la ubicación. */
internal enum class LocationReason {
    /** De ella depende pagar al recibir ([payDependsOnLocation]): la línea en la barra y el detalle en la sección de pago. */
    PayDependsOnIt,

    /** No consta que dependa, pero en duda se le pide igual: el detalle en la barra, que es donde seguro se lee. */
    InDoubt,
}

/**
 * Siempre que se vaya a pedir la ubicación ([asksForLocation]) se explica antes (Jesús, 2026-12-28, CA-CHK-16). Sin
 * cotización el botón no confirma, así que no se pide ni se dice nada; mientras se vuelve a cotizar decide la anterior, para
 * que no parpadee.
 */
internal fun CheckoutUiState.locationReason(): LocationReason? =
    when {
        quote == null || !copy(quoteStatus = QuoteStatus.Ready).asksForLocation() -> null
        payDependsOnLocation() -> LocationReason.PayDependsOnIt
        else -> LocationReason.InDoubt
    }

/** Lo que explica para qué se lee la ubicación va solo antes del primer diálogo del sistema. */
internal fun confirmReason(
    reason: LocationReason?,
    asked: Boolean,
    granted: Boolean,
): LocationReason? = reason.takeIf { !asked && !granted }

/**
 * Para qué se usa la ubicación, encima del botón y hasta que se pregunta. A quien la necesita para pagar al recibir, en
 * una línea: lo demás va en la sección de pago ([LocationDetail]), para que la barra no tape cómo se paga (Jesús,
 * 2026-12-26). En duda esa línea sería falsa, así que va el detalle entero, aquí y no en la sección, que en un celular
 * pequeño queda más abajo y se preguntaría sin que se haya visto. No dice cuándo ni cuántas veces se
 * lee: con el permiso ya dado se lee al abrir el checkout, y otra vez si esa lectura caducó (C2-004). La
 * ubicación es una de las evidencias para validar el pago al recibir (`antifraude.md`), pero no la única: un cliente
 * conocido paga al recibir sin ella, y el GPS mide la distancia al punto de entrega, no una «zona». Por eso el detalle
 * dice que se puede pedir igual. La de direcciones ([com.tindivo.customer.feature.addresses.LocationReasonLine])
 * conserva la suya, que ahí sí es «llegar a tu puerta».
 */
@Composable
internal fun ConfirmLocationReason(
    reason: LocationReason,
    modifier: Modifier = Modifier,
) {
    val text =
        when (reason) {
            LocationReason.PayDependsOnIt -> R.string.checkout_location_reason
            LocationReason.InDoubt -> R.string.checkout_location_detail
        }
    // Sin tarjeta: así cabe en una línea a 360 dp y la barra no tapa cómo se paga.
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Decorativo: el texto de al lado ya lo dice todo.
        val color = MaterialTheme.colorScheme.onSurfaceVariant
        Icon(TindivoIcons.Place, contentDescription = null, tint = color, modifier = Modifier.size(16.dp))
        Text(text = stringResource(text), style = MaterialTheme.typography.bodySmall, color = color)
    }
}

/** El resto de la explicación, en la sección de pago: qué se lee y que sin ella también se puede pedir. */
@Composable
internal fun LocationDetail() {
    Text(
        text = stringResource(R.string.checkout_location_detail),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
