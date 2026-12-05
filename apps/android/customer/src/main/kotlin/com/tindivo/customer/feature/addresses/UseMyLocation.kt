package com.tindivo.customer.feature.addresses

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.tindivo.customer.R

/** Los dos permisos de ubicación en tiempo de uso: la persona puede dar solo el aproximado y también sirve. */
private val LOCATION_PERMISSIONS =
    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

/**
 * Lo que la pantalla necesita para pedir la ubicación: [request] pide el permiso si falta y, con él, lanza UNA lectura;
 * [canReadSilently] dice si el permiso ya está concedido (entonces se puede leer sin preguntar nada, D-E).
 */
internal class LocationRequester(
    val available: Boolean,
    val canReadSilently: () -> Boolean,
    val request: () -> Unit,
    /** ¿Un toque abriría ahora el diálogo del sistema? Entonces va antes la línea que explica para qué. */
    val showReason: () -> Boolean = { false },
)

/** Qué hace un toque en «Usar mi ubicación» (la decisión pura de [LocationRequester.request]). */
internal enum class LocationTap { ReadNow, AskNow, StayDeclined, StayDeniedForever }

/**
 * [answer] es lo último que la persona contestó EN ESTA pantalla (`null` si aún no se le pidió). Con el permiso
 * concedido se lee sin preguntar. Tras negar (una vez o para siempre) el diálogo no se relanza solo: se repite el aviso
 * y la persona sigue a mano. Un «Concedido» anterior con el permiso ya perdido es «solo esta vez»: un toque nuevo sí
 * puede volver a pedirlo.
 */
internal fun locationTap(
    granted: Boolean,
    answer: LocationPermission?,
): LocationTap =
    when {
        granted -> LocationTap.ReadNow
        answer == LocationPermission.Denied -> LocationTap.StayDeclined
        answer == LocationPermission.DeniedForever -> LocationTap.StayDeniedForever
        else -> LocationTap.AskNow
    }

/** La línea de «para qué» se ve exactamente cuando el próximo toque abriría el diálogo del sistema. */
internal fun locationReasonVisible(
    granted: Boolean,
    answer: LocationPermission?,
): Boolean = locationTap(granted, answer) == LocationTap.AskNow

/**
 * «Usar mi ubicación»: el permiso se pide SOLO cuando la persona lo toca (nunca solo al abrir el mapa; con el permiso ya
 * concedido sí se lee solo, sin diálogo). Sin Google Play services no se ofrece. Si la persona sale del formulario, la
 * lectura en curso se cancela; girar la pantalla no cuenta como salir. Lo mismo si la app pasa a segundo plano (Inicio,
 * pantalla bloqueada) con el formulario aún compuesto: [onForegroundChanged] cancela la lectura y, al volver, no se pide
 * otra sin un toque nuevo (CAX-001). Es el mismo composable en la pantalla de Mi cuenta y en el formulario del checkout.
 */
@Composable
internal fun rememberLocationRequester(
    state: AddressFormState,
    onPermission: (LocationPermission) -> Unit,
    onLeave: () -> Unit,
    onForegroundChanged: (Boolean) -> Unit,
): LocationRequester {
    val context = LocalContext.current
    val activity = LocalActivity.current
    val leave = rememberUpdatedState(onLeave)
    DisposableEffect(Unit) {
        onDispose { if (activity?.isChangingConfigurations != true) leave.value() }
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    val foregroundChanged = rememberUpdatedState(onForegroundChanged)
    DisposableEffect(lifecycleOwner) {
        val observer =
            LocateForegroundObserver(
                isChangingConfigurations = { activity?.isChangingConfigurations == true },
                onForegroundChanged = { foregroundChanged.value(it) },
            )
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    var answer by rememberSaveable { mutableStateOf<LocationPermission?>(null) }
    var granted by remember { mutableStateOf(hasLocationPermission(context)) }
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
            val result = permissionAnswer(grants, activity)
            answer = result
            granted = result == LocationPermission.Granted
            onPermission(result)
        }
    val permission = rememberUpdatedState(onPermission)
    return remember(state.locate.available, context, launcher) {
        LocationRequester(
            available = state.locate.available,
            canReadSilently = { hasLocationPermission(context) },
            request = {
                granted = hasLocationPermission(context)
                when (locationTap(granted, answer)) {
                    LocationTap.ReadNow -> permission.value(LocationPermission.Granted)
                    LocationTap.AskNow -> launcher.launch(LOCATION_PERMISSIONS)
                    LocationTap.StayDeclined -> permission.value(LocationPermission.Denied)
                    LocationTap.StayDeniedForever -> permission.value(LocationPermission.DeniedForever)
                }
            },
            showReason = { locationReasonVisible(granted, answer) },
        )
    }
}

/** «Para que el motorizado llegue a tu puerta»: una línea (no un modal) antes del primer diálogo del sistema. */
@Composable
internal fun LocationReasonLine(modifier: Modifier = Modifier) {
    Text(
        text = stringResource(R.string.location_reason),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = modifier,
    )
}

/** «Activar en Ajustes»: un enlace discreto (no un modal), solo cuando Android ya no volverá a preguntar. */
@Composable
internal fun LocationSettingsLink(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    TextButton(onClick = onClick, modifier = modifier.heightIn(min = 48.dp)) {
        Text(text = stringResource(R.string.address_form_locate_settings))
    }
}

internal fun LocateNotice.messageRes(): Int =
    when (this) {
        LocateNotice.Denied -> R.string.address_form_locate_denied
        LocateNotice.DeniedForever -> R.string.address_form_locate_denied_forever
        LocateNotice.Off -> R.string.address_form_locate_off
        LocateNotice.NoFix -> R.string.address_form_locate_no_fix
        LocateNotice.Unavailable -> R.string.address_form_locate_unavailable
    }

internal fun hasLocationPermission(context: Context): Boolean =
    LOCATION_PERMISSIONS.any { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }

/**
 * Basta con uno de los dos (el aproximado también sirve). Negado y sin «explicar por qué» del sistema, Android ya no
 * vuelve a mostrar el diálogo: queda negado para siempre y solo se arregla en Ajustes.
 */
private fun permissionAnswer(
    grants: Map<String, Boolean>,
    activity: Activity?,
): LocationPermission =
    when {
        grants.values.any { it } -> {
            LocationPermission.Granted
        }

        activity != null &&
            LOCATION_PERMISSIONS.none { ActivityCompat.shouldShowRequestPermissionRationale(activity, it) } -> {
            LocationPermission.DeniedForever
        }

        else -> {
            LocationPermission.Denied
        }
    }

internal fun openAppSettings(context: Context) {
    val intent =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
        context.startActivity(intent)
    } catch (ignored: ActivityNotFoundException) {
        // Un teléfono sin esa pantalla de Ajustes: el mensaje ya dice que se puede seguir a mano.
    }
}
