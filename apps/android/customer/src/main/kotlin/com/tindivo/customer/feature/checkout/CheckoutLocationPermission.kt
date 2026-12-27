package com.tindivo.customer.feature.checkout

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.customer.R

/** Los dos permisos de ubicación en tiempo de uso: con solo el aproximado la lectura también sirve. */
private val LOCATION_PERMISSIONS =
    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

/** ¿A este pedido le sirve la ubicación? Solo al que se paga al recibir en delivery; ni al prepago ni al recojo. */
internal fun CheckoutUiState.needsLocation(): Boolean = !isPickup && (pay == PayMethod.Cash || pay == PayMethod.Yape)

/**
 * ¿Se le pide y se le lee? A un cliente de confianza no, ni en silencio con el permiso ya dado (Jesús, 2026-12-27,
 * CA-CHK-19). Tiene que constar en las dos respuestas del servidor: `GET /customer/payment-options` dijo `trusted`
 * ([CheckoutUiState.previousPurchase]) y la cotización de ahora no trae `prepaid`. Si falta una o no coinciden (dejó de
 * serlo, no se pudo leer, no hay cotización), en duda se pide como a cualquiera.
 */
internal fun CheckoutUiState.asksForLocation(): Boolean =
    needsLocation() && !(previousPurchase && quoteStatus == QuoteStatus.Ready && quote.confirmsTrust())

/** ¿La cotización es la de un cliente de confianza? Solo a él el servidor no le manda `prepaid` (`planQuotePayment`). */
internal fun QuoteView?.confirmsTrust(): Boolean {
    val options = this?.options.orEmpty()
    return options.isNotEmpty() && options.none { it.method == PayMethod.Prepaid }
}

/**
 * ¿De la ubicación depende que pueda pagar al recibir? Solo a esa persona se le dice que la comparta (Jesús,
 * 2026-12-27). Lo dice el servidor: a quien ya es de confianza la cotización no le trae `prepaid` junto a las opciones al
 * recibir, y si se lo trae porque los importes son dudosos, `GET /customer/payment-options` ya dijo que lo es
 * ([CheckoutUiState.previousPurchase]). Sin cotización no se sabe y no se dice nada. Es solo lo que se explica: a quién
 * se le pide el permiso lo dice [asksForLocation].
 */
internal fun CheckoutUiState.payDependsOnLocation(): Boolean =
    needsLocation() && !previousPurchase && quote?.options.orEmpty().any { it.method == PayMethod.Prepaid }

/** Qué hace un toque en «Confirmar pedido» respecto al permiso de ubicación. */
internal enum class ConfirmStep { AskPermission, Ignore, Confirm }

/** Lo que explica para qué se lee la ubicación va solo a quien le sirve y antes del primer diálogo del sistema. */
internal fun confirmReasonVisible(
    payDependsOnLocation: Boolean,
    asked: Boolean,
    granted: Boolean,
): Boolean = payDependsOnLocation && !asked && !granted

/** El toque de «Confirmar pedido» y si hay que decir antes para qué se pide la ubicación (barra y sección de pago). */
internal class ConfirmWithLocation(
    val onClick: () -> Unit,
    val showReason: Boolean,
)

/**
 * La decisión pura de [rememberConfirmWithLocation]. Mientras el diálogo del sistema espera respuesta ([waitingAnswer])
 * un toque más no confirma: el pedido sigue solo cuando la persona contesta.
 */
internal fun confirmStep(
    asksForLocation: Boolean,
    asked: Boolean,
    waitingAnswer: Boolean,
    granted: Boolean,
): ConfirmStep =
    when {
        waitingAnswer -> ConfirmStep.Ignore
        asksForLocation && !asked && !granted -> ConfirmStep.AskPermission
        else -> ConfirmStep.Confirm
    }

/**
 * La acción de «Confirmar pedido» con la ubicación en tiempo de ejecución (CUS-CHK-009). Si el pedido la lee y aún no
 * hay permiso, lo pide UNA vez por pantalla y, diga lo que diga la persona, sigue con [onConfirm]: negar el permiso
 * nunca impide pedir (CA-CHK-10). Si ya lo negó para siempre, Android no muestra el diálogo y devuelve la negativa al
 * instante: el pedido sigue igual. Un toque mientras el diálogo está abierto se ignora. Al cliente de confianza no se le
 * pide ([asksForLocation]).
 */
@Composable
internal fun rememberConfirmWithLocation(
    state: CheckoutUiState,
    onConfirm: () -> Unit,
): ConfirmWithLocation {
    val context = LocalContext.current
    var asked by rememberSaveable { mutableStateOf(false) }
    var waitingAnswer by rememberSaveable { mutableStateOf(false) }
    val latestConfirm = rememberUpdatedState(onConfirm)
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            waitingAnswer = false
            latestConfirm.value()
        }
    val asksForLocation = state.asksForLocation()
    val onClick = {
        when (confirmStep(asksForLocation, asked, waitingAnswer, hasLocationPermission(context))) {
            ConfirmStep.AskPermission -> {
                asked = true
                waitingAnswer = true
                launcher.launch(LOCATION_PERMISSIONS)
            }

            ConfirmStep.Ignore -> {
                Unit
            }

            ConfirmStep.Confirm -> {
                onConfirm()
            }
        }
    }
    val showReason = confirmReasonVisible(state.payDependsOnLocation(), asked, hasLocationPermission(context))
    return ConfirmWithLocation(onClick, showReason)
}

/**
 * Para qué se usa la ubicación, en una línea encima del botón y hasta que se pregunta: lo demás va en la sección de
 * pago ([LocationDetail]), para que la barra no tape cómo se paga (Jesús, 2026-12-26). No dice cuándo ni cuántas veces se
 * lee: con el permiso ya dado se lee al abrir el checkout, y otra vez si esa lectura caducó (C2-004). La
 * ubicación es una de las evidencias para validar el pago al recibir (`antifraude.md`), pero no la única: un cliente
 * conocido paga al recibir sin ella, y el GPS mide la distancia al punto de entrega, no una «zona». Por eso el detalle
 * dice que se puede pedir igual. La de direcciones ([com.tindivo.customer.feature.addresses.LocationReasonLine])
 * conserva la suya, que ahí sí es «llegar a tu puerta».
 */
@Composable
internal fun ConfirmLocationReason(modifier: Modifier = Modifier) {
    // Sin tarjeta: así cabe en una línea a 360 dp y la barra no tapa cómo se paga.
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Decorativo: el texto de al lado ya lo dice todo.
        Icon(imageVector = TindivoIcons.Place, contentDescription = null, modifier = Modifier.size(16.dp))
        Text(text = stringResource(R.string.checkout_location_reason), style = MaterialTheme.typography.bodySmall)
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

private fun hasLocationPermission(context: Context): Boolean =
    LOCATION_PERMISSIONS.any { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }
