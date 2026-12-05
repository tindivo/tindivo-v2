package com.tindivo.customer.feature.checkout

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.core.content.ContextCompat
import com.tindivo.customer.R

/** Los dos permisos de ubicación en tiempo de uso: con solo el aproximado la lectura también sirve. */
private val LOCATION_PERMISSIONS =
    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

/** ¿Este pedido lee la ubicación? Solo el que se paga al recibir en delivery; el prepago y el recojo no la necesitan. */
internal fun CheckoutUiState.needsLocation(): Boolean = !isPickup && (pay == PayMethod.Cash || pay == PayMethod.Yape)

/** Qué hace un toque en «Confirmar pedido» respecto al permiso de ubicación. */
internal enum class ConfirmStep { AskPermission, Ignore, Confirm }

/** La línea «Para que el motorizado llegue a tu puerta» va solo antes del primer diálogo del sistema. */
internal fun confirmReasonVisible(
    needsLocation: Boolean,
    asked: Boolean,
    granted: Boolean,
): Boolean = needsLocation && !asked && !granted

/** El toque de «Confirmar pedido» y si hay que mostrar antes la línea que explica para qué se pide la ubicación. */
internal class ConfirmWithLocation(
    val onClick: () -> Unit,
    val showReason: Boolean,
)

/**
 * La decisión pura de [rememberConfirmWithLocation]. Mientras el diálogo del sistema espera respuesta ([waitingAnswer])
 * un toque más no confirma: el pedido sigue solo cuando la persona contesta.
 */
internal fun confirmStep(
    needsLocation: Boolean,
    asked: Boolean,
    waitingAnswer: Boolean,
    granted: Boolean,
): ConfirmStep =
    when {
        waitingAnswer -> ConfirmStep.Ignore
        needsLocation && !asked && !granted -> ConfirmStep.AskPermission
        else -> ConfirmStep.Confirm
    }

/**
 * La acción de «Confirmar pedido» con la ubicación en tiempo de ejecución (CUS-CHK-009). Si el pedido la lee y aún no
 * hay permiso, lo pide UNA vez por pantalla y, diga lo que diga la persona, sigue con [onConfirm]: negar el permiso
 * nunca impide pedir (CA-CHK-10). Si ya lo negó para siempre, Android no muestra el diálogo y devuelve la negativa al
 * instante: el pedido sigue igual. Un toque mientras el diálogo está abierto se ignora.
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
    val needsLocation = state.needsLocation()
    val onClick = {
        when (confirmStep(needsLocation, asked, waitingAnswer, hasLocationPermission(context))) {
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
    return ConfirmWithLocation(onClick, confirmReasonVisible(needsLocation, asked, hasLocationPermission(context)))
}

/** «Para que el motorizado llegue a tu puerta», bajo el botón, hasta que se hace el primer pedido. */
@Composable
internal fun ConfirmLocationReason(modifier: Modifier = Modifier) {
    Text(
        text = stringResource(R.string.location_reason),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = modifier,
    )
}

private fun hasLocationPermission(context: Context): Boolean =
    LOCATION_PERMISSIONS.any { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }
