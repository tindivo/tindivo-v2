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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.tindivo.customer.R
import com.tindivo.customer.support.LOCATION_PERMISSIONS
import com.tindivo.customer.support.LocationPermission
import com.tindivo.customer.support.LocationTap
import com.tindivo.customer.support.hasLocationPermission
import com.tindivo.customer.support.locationTap
import com.tindivo.customer.support.permissionAnswer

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
    /** ¿El permiso está concedido ahora? Con él, un aviso de «sin permiso» ya no corresponde. */
    val permissionGranted: () -> Boolean = { false },
)

/**
 * Sin un toque de la persona NUNCA se pide ni se relanza el diálogo: lo único que se hace solo es leer, y solo con el
 * permiso ya concedido (D-E, CAX-001).
 */
internal fun shouldReadWithoutTap(granted: Boolean): Boolean = granted

/**
 * La línea de «para qué» va solo antes del PRIMER diálogo (o del primero tras «solo esta vez»): tras una negativa el
 * toque vuelve a preguntar, pero la línea no se repite.
 */
internal fun locationReasonVisible(
    granted: Boolean,
    answer: LocationPermission?,
): Boolean = !granted && (answer == null || answer == LocationPermission.Granted)

/** Un aviso de «sin permiso» deja de verse en cuanto el permiso está concedido (p. ej. al volver de Ajustes). */
internal fun locateNoticeVisible(
    notice: LocateNotice,
    granted: Boolean,
): Boolean = !(granted && (notice == LocateNotice.Denied || notice == LocateNotice.DeniedForever))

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
    var granted by remember { mutableStateOf(hasLocationPermission(context)) }
    // Al volver a primer plano (p. ej. de Ajustes) se vuelve a leer el permiso: el estado no queda viejo.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { granted = hasLocationPermission(context) }
    var answer by rememberSaveable { mutableStateOf<LocationPermission?>(null) }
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
            canReadSilently = { shouldReadWithoutTap(hasLocationPermission(context)) },
            request = {
                granted = hasLocationPermission(context)
                when (locationTap(granted, answer)) {
                    LocationTap.ReadNow -> permission.value(LocationPermission.Granted)
                    LocationTap.AskNow -> launcher.launch(LOCATION_PERMISSIONS)
                    LocationTap.StayDeniedForever -> permission.value(LocationPermission.DeniedForever)
                }
            },
            showReason = { locationReasonVisible(granted, answer) },
            permissionGranted = { granted },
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
