package com.tindivo.customer.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.google.android.gms.maps.GoogleMapOptions
import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.model.LatLng
import com.google.maps.android.compose.GoogleMap
import com.google.maps.android.compose.MapUiSettings
import com.google.maps.android.compose.Marker
import com.google.maps.android.compose.rememberCameraPositionState
import com.google.maps.android.compose.rememberMarkerState

private const val PLACE_ZOOM = 16f

/**
 * Un mapa de solo lectura con un marcador en [latitude], [longitude]: sin gestos, sin controles y en modo ligero
 * (imagen casi estática), porque solo sirve para ubicar un local. Es lo común a quien necesite enseñar un punto sin
 * dejar elegirlo; el que elige un punto es `AddressMap`. Sin clave de Google (la CI) sale en blanco: las pruebas de
 * captura pasan un marcador de posición en su lugar.
 */
@Composable
internal fun PlaceMap(
    latitude: Double,
    longitude: Double,
    modifier: Modifier = Modifier,
) {
    val position = LatLng(latitude, longitude)
    val camera =
        rememberCameraPositionState(key = "$latitude,$longitude") {
            this.position = CameraPosition.fromLatLngZoom(position, PLACE_ZOOM)
        }
    GoogleMap(
        modifier = modifier,
        cameraPositionState = camera,
        googleMapOptionsFactory = { GoogleMapOptions().liteMode(true) },
        uiSettings =
            MapUiSettings(
                compassEnabled = false,
                indoorLevelPickerEnabled = false,
                mapToolbarEnabled = false,
                myLocationButtonEnabled = false,
                rotationGesturesEnabled = false,
                scrollGesturesEnabled = false,
                scrollGesturesEnabledDuringRotateOrZoom = false,
                tiltGesturesEnabled = false,
                zoomControlsEnabled = false,
                zoomGesturesEnabled = false,
            ),
    ) {
        Marker(state = rememberMarkerState(key = "$latitude,$longitude", position = position))
    }
}
