package com.tindivo.customer.feature.checkout

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import com.tindivo.customer.feature.PayMethod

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

/** Qué hace un toque en «Confirmar pedido» respecto al permiso de ubicación. */
internal enum class ConfirmStep { AskPermission, Ignore, Confirm }

/** El toque de «Confirmar pedido» y qué hay que decir antes de pedir la ubicación (barra y sección de pago). */
internal class ConfirmWithLocation(
    val onClick: () -> Unit,
    val reason: LocationReason?,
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
    val reason = confirmReason(state.locationReason(), asked, hasLocationPermission(context))
    return ConfirmWithLocation(onClick, reason)
}

private fun hasLocationPermission(context: Context): Boolean =
    LOCATION_PERMISSIONS.any { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }
