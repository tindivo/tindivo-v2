package com.tindivo.customer.support

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

/** Los dos permisos de ubicación en tiempo de uso: la persona puede dar solo el aproximado y también sirve. */
internal val LOCATION_PERMISSIONS =
    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

/** Qué contestó la persona al pedirle el permiso de ubicación (o que ya lo tenía). */
internal enum class LocationPermission { Granted, Denied, DeniedForever }

/** Qué hace un toque en «Usar mi ubicación» o en «Activar» de Cuenta (la decisión pura de quien pide el permiso). */
internal enum class LocationTap { ReadNow, AskNow, StayDeniedForever }

/**
 * Esto solo se evalúa ante un TOQUE explícito de la persona. [answer] es lo último que contestó EN ESTA pantalla (`null`
 * si aún no se le pidió). Con el permiso concedido se lee sin preguntar. Tras negar UNA vez, un toque nuevo vuelve a
 * abrir el diálogo (Android lo corta solo tras la segunda negativa, y entonces es [LocationTap.StayDeniedForever]). Un
 * «Concedido» anterior con el permiso ya perdido es «solo esta vez»: un toque nuevo también puede volver a pedirlo.
 */
internal fun locationTap(
    granted: Boolean,
    answer: LocationPermission?,
): LocationTap =
    when {
        granted -> LocationTap.ReadNow
        answer == LocationPermission.DeniedForever -> LocationTap.StayDeniedForever
        else -> LocationTap.AskNow
    }

internal fun hasLocationPermission(context: Context): Boolean =
    LOCATION_PERMISSIONS.any { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }

/**
 * Basta con uno de los dos (el aproximado también sirve). Negado y sin «explicar por qué» del sistema, Android ya no
 * vuelve a mostrar el diálogo: queda negado para siempre y solo se arregla en Ajustes.
 */
internal fun permissionAnswer(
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

/** Abre la pantalla de la app en Ajustes del sistema. No pide ningún permiso: lo hace la persona allí. */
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
