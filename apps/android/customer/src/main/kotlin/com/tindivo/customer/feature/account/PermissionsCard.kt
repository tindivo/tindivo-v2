package com.tindivo.customer.feature.account

import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.customer.R
import com.tindivo.customer.push.NotificationStatus
import com.tindivo.customer.push.NotificationsToggleRow
import com.tindivo.customer.push.ToggleAction
import com.tindivo.customer.support.LOCATION_PERMISSIONS
import com.tindivo.customer.support.LocationPermission
import com.tindivo.customer.support.LocationTap
import com.tindivo.customer.support.hasLocationPermission
import com.tindivo.customer.support.locationTap
import com.tindivo.customer.support.openAppSettings
import com.tindivo.customer.support.permissionAnswer

/**
 * «Permisos» en Cuenta: los avisos de los pedidos y la ubicación, juntos, con la explicación en la propia fila antes de
 * cualquier toque. Aquí se recuperan los dos si la persona los negó; nada de esto pide un permiso sola.
 */
@Composable
internal fun PermissionsCard(
    notifications: NotificationStatus?,
    onToggleNotifications: () -> Unit,
) {
    TindivoCard(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = stringResource(R.string.account_permissions_title),
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp).semantics { heading() },
        )
        if (notifications != null) {
            Box(modifier = Modifier.padding(horizontal = 16.dp)) {
                val hint =
                    if (!notifications.on && notifications.toggle() == ToggleAction.OpenSettings) {
                        stringResource(R.string.push_toggle_hint_settings)
                    } else {
                        null
                    }
                NotificationsToggleRow(on = notifications.on, onToggle = onToggleNotifications, hint = hint)
            }
            HorizontalDivider(color = TindivoColors.border)
        }
        val context = LocalContext.current
        var granted by remember { mutableStateOf(hasLocationPermission(context)) }
        // Al volver de Ajustes la fila se pone al día sin reiniciar nada.
        LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { granted = hasLocationPermission(context) }
        val activity = LocalActivity.current
        var answer by rememberSaveable { mutableStateOf<LocationPermission?>(null) }
        val launcher =
            rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
                val result = permissionAnswer(grants, activity)
                answer = result
                granted = result == LocationPermission.Granted
            }
        LocationPermissionRow(
            granted = granted,
            deniedForever = answer == LocationPermission.DeniedForever,
            onEnable = {
                when (locationTap(granted, answer)) {
                    LocationTap.AskNow -> launcher.launch(LOCATION_PERMISSIONS)
                    LocationTap.StayDeniedForever -> openAppSettings(context)
                    LocationTap.ReadNow -> granted = true
                }
            },
        )
    }
}

/**
 * La fila «Ubicación»: concedida, solo informa; sin permiso, explica para qué sirve y ofrece «Activar», que pasa a
 * «Abrir Ajustes» en cuanto se sabe que el sistema ya no va a preguntar ([deniedForever]).
 */
@Composable
internal fun LocationPermissionRow(
    granted: Boolean,
    onEnable: () -> Unit,
    deniedForever: Boolean = false,
) {
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(text = stringResource(R.string.account_location_label), style = MaterialTheme.typography.bodyLarge)
            Text(
                text = stringResource(if (granted) R.string.account_location_on else R.string.account_location_off),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (!granted) {
            TextButton(onClick = onEnable, modifier = Modifier.heightIn(min = 48.dp)) {
                // Negada para siempre, el sistema ya no muestra el diálogo: lo único útil es Ajustes.
                val label = if (deniedForever) R.string.checkout_gps_open_settings else R.string.account_location_enable
                Text(text = stringResource(label))
            }
        }
    }
}
