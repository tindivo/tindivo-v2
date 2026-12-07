package com.tindivo.customer.feature.catalog.business

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.core.designsystem.TindivoTextButton
import com.tindivo.customer.R
import com.tindivo.customer.ui.PlaceMap

private val MAP_HEIGHT = 160.dp

/** Etiqueta de pruebas de la hoja de información. */
internal const val BUSINESS_INFO_TAG = "business_info"

/**
 * La hoja «Información del negocio» (CUS-CAT-021, CUS-CAT-027): mapa de solo lectura, dirección, «Cómo llegar»,
 * horario de la semana y modalidades. Sin teléfono ni WhatsApp (CUS-CAT-026). [map] es el mapa; las pruebas de captura
 * ponen un marcador de posición porque sin clave de Google sale en blanco.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BusinessInfoSheet(
    info: BusinessInfoUi,
    onDismiss: () -> Unit,
    map: @Composable (Modifier) -> Unit = { modifier -> DefaultMap(info, modifier) },
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        val context = LocalContext.current
        BusinessInfoContent(info = info, onDirections = { openDirections(context, info) }, map = map)
    }
}

@Composable
private fun DefaultMap(
    info: BusinessInfoUi,
    modifier: Modifier,
) {
    val lat = info.latitude
    val lng = info.longitude
    if (lat != null && lng != null) PlaceMap(latitude = lat, longitude = lng, modifier = modifier)
}

/** El contenido de la hoja, aparte de su ventana para poder verlo en las capturas. */
@Composable
internal fun BusinessInfoContent(
    info: BusinessInfoUi,
    onDirections: () -> Unit,
    map: @Composable (Modifier) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .testTag(BUSINESS_INFO_TAG)
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = TindivoSpacing.screen)
                .padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = stringResource(R.string.business_info_title),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.semantics { heading() },
            )
            Text(
                text = info.name,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (info.hasLocation) {
            LocationBlock(info, onDirections, map)
        } else if (info.address != null) {
            AddressRow(info.address)
        }
        ScheduleBlock(info.week)
        if (info.modalities.isNotEmpty()) ModalitiesBlock(info.modalities)
    }
}

@Composable
private fun LocationBlock(
    info: BusinessInfoUi,
    onDirections: () -> Unit,
    map: @Composable (Modifier) -> Unit,
) {
    val mapDescription = stringResource(R.string.business_info_map, info.name)
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Section(stringResource(R.string.business_info_where))
        map(
            Modifier
                .fillMaxWidth()
                .height(MAP_HEIGHT)
                .clip(MaterialTheme.shapes.medium)
                .semantics { contentDescription = mapDescription },
        )
        info.address?.let { AddressRow(it) }
        TindivoTextButton(text = stringResource(R.string.business_info_directions), onClick = onDirections)
    }
}

@Composable
private fun AddressRow(address: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
        Icon(
            imageVector = TindivoIcons.Place,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
        )
        Text(text = address, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun ScheduleBlock(week: List<WeekRowUi>) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Section(stringResource(R.string.business_info_schedule))
        if (week.isEmpty()) {
            Text(
                text = stringResource(R.string.business_info_no_schedule),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            week.forEach { DayRow(it) }
        }
    }
}

/** Un día del horario: hoy va en negrita sobre `primaryContainer`; el día sin turno dice «Cerrado». */
@Composable
private fun DayRow(row: WeekRowUi) {
    val today = stringResource(R.string.business_info_today)
    val weight = if (row.today) FontWeight.Bold else FontWeight.Normal
    val background = if (row.today) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(background)
                .padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = if (row.today) "${row.day} · $today" else row.day,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = weight,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = if (row.closed) stringResource(R.string.business_info_day_closed) else row.shifts.joinToString("\n"),
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = weight,
            color = if (row.closed) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun ModalitiesBlock(modalities: List<Modality>) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Section(stringResource(R.string.business_info_modalities))
        modalities.forEach {
            Text(
                text =
                    stringResource(
                        if (it == Modality.Delivery) R.string.business_info_delivery else R.string.business_info_pickup,
                    ),
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
private fun Section(title: String) {
    Text(
        text = title,
        style = MaterialTheme.typography.titleSmall,
        modifier = Modifier.semantics { heading() },
    )
}

/**
 * «Cómo llegar»: lanza el intent `geo:` con las coordenadas. Sin app de mapas que lo atienda (raro) abre el mismo punto
 * en el navegador; sin coordenadas válidas no hace nada.
 */
internal fun openDirections(
    context: Context,
    info: BusinessInfoUi,
) {
    val geo = geoUri(info.latitude, info.longitude, info.name) ?: return
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, geo.toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: ActivityNotFoundException) {
        val lat = info.latitude ?: return
        val lng = info.longitude ?: return
        try {
            context.startActivity(
                Intent(Intent.ACTION_VIEW, webMapsUri(lat, lng).toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
        } catch (_: ActivityNotFoundException) {
            // Ni app de mapas ni navegador: se avisa y la persona se queda en la pantalla.
            Toast.makeText(context, R.string.link_unavailable, Toast.LENGTH_SHORT).show()
        }
    }
}
