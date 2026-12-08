package com.tindivo.customer.feature.catalog.business

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.customer.R
import com.tindivo.customer.ui.BusinessMonogram

private val LOGO = 76.dp

/** Lo que la hoja de la cabecera sube sobre la portada: 28 dp del tablero más el espacio entre filas. */
private val HEADER_OVERLAP = 40.dp
private const val MARK_RATIO = 158f / 93f

/**
 * Sube [by] el contenido sobre lo que tiene encima, sin dejar hueco debajo: la hoja de la cabecera monta sobre la
 * portada como en el tablero.
 */
internal fun Modifier.pullUp(by: Dp): Modifier =
    layout { measurable, constraints ->
        val placeable = measurable.measure(constraints)
        val dy = by.roundToPx()
        layout(placeable.width, (placeable.height - dy).coerceAtLeast(0)) { placeable.place(0, -dy) }
    }

/**
 * La cabecera: logo redondo de 76 dp, nombre de 26 sp, el giro y, si está cerrado, la píldora «Cerrado ahora».
 * La hoja blanca se monta sobre ella ([overlap] = alto que sube, contando el espacio entre filas).
 */
@Composable
internal fun BusinessHeader(
    business: BusinessDetailUi,
    closed: Boolean = false,
    overlap: Dp = HEADER_OVERLAP,
    onInfo: (() -> Unit)? = null,
    closedMode: OrderingMode.Closed? = null,
) {
    val sheet =
        Modifier
            .pullUp(overlap)
            .background(
                MaterialTheme.colorScheme.surfaceContainerLowest,
                RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
            )
    Column(
        modifier = Modifier.fillMaxWidth().then(sheet).padding(horizontal = TindivoSpacing.screen),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        BusinessLogo(business, closed = closed, modifier = Modifier.pullUp(LOGO / 2))
        Row(
            modifier = Modifier.padding(top = TindivoSpacing.tight),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = business.name,
                style = MaterialTheme.typography.headlineMedium,
                modifier = Modifier.weight(1f, fill = false).semantics { heading() },
            )
            onInfo?.let { InfoButton(onClick = it, businessName = business.name) }
        }
        business.tagline?.let {
            Text(
                text = it,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (!closed) {
            statusLine(business)?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 2.dp),
                )
            }
        }
        if (closed) {
            Surface(
                shape = CircleShape,
                color = TindivoColors.warningContainer,
                contentColor = TindivoColors.onWarningContainer,
                modifier = Modifier.padding(top = 6.dp),
            ) {
                Text(
                    text = closedPillText(closedMode),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                )
            }
        }
        // Debajo de la hoja con portada queda aire hasta la primera sección, como el tablero.
        Box(modifier = Modifier.size(TindivoSpacing.tight))
    }
}

/**
 * La píldora de un negocio cerrado dice cuándo abre si se sabe («Cerrado · abre hoy a las 18:00»); si no hay próxima
 * apertura, o hoy todavía no confirmó, «Cerrado ahora».
 */
@Composable
internal fun closedPillText(mode: OrderingMode.Closed?): String {
    val status = mode?.status
    val opensAt = status?.opensAt
    return when {
        status == null || status.notConfirmed || opensAt == null -> stringResource(R.string.business_closed_title)
        status.daysAhead == 0 -> stringResource(R.string.business_pill_opens_today, opensAt)
        status.daysAhead == 1 -> stringResource(R.string.business_pill_opens_tomorrow, opensAt)
        else -> stringResource(R.string.business_pill_opens_day, mode.opensDay.orEmpty(), opensAt)
    }
}

/** La «i» junto al nombre: abre la hoja con ubicación, horario y modalidades. Toque de 48 dp. */
@Composable
private fun InfoButton(
    onClick: () -> Unit,
    businessName: String,
) {
    IconButton(onClick = onClick, modifier = Modifier.size(TindivoSpacing.touchTarget)) {
        Icon(
            imageVector = TindivoIcons.Info,
            contentDescription = stringResource(R.string.business_info_open, businessName),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(22.dp),
        )
    }
}

/**
 * «Abierto · 25–35 min» bajo el nombre. Solo con lo que la carta ya trae: sin tiempo se omite ese trozo, y un negocio
 * en modo catálogo no dice «Abierto» (se pide por WhatsApp). La tarifa de delivery no llega en la carta (depende de la
 * dirección), así que no se muestra.
 */
@Composable
private fun statusLine(business: BusinessDetailUi): String? {
    val eta = business.etaLabel()?.let { stringResource(R.string.catalog_eta, it.first, it.second) }
    return statusParts(business, open = stringResource(R.string.catalog_open_now), eta = eta)
}

/** Une los trozos que existen con « · »; `null` si no hay ninguno. */
internal fun statusParts(
    business: BusinessDetailUi,
    open: String,
    eta: String?,
): String? =
    listOfNotNull(open.takeIf { !business.catalogOnly }, eta.takeIf { !business.catalogOnly })
        .takeIf { it.isNotEmpty() }
        ?.joinToString(" · ")

/** El rango de minutos si llegó entero y con sentido; si no, `null`. */
internal fun BusinessDetailUi.etaLabel(): Pair<Int, Int>? {
    val min = etaMin ?: return null
    val max = etaMax ?: return null
    return if (min in 1..max) min to max else null
}

/** El logo en un círculo con borde blanco y sombra; sin logo, el monograma del negocio (debajo de la foto: cubre la carga y el fallo). */
@Composable
private fun BusinessLogo(
    business: BusinessDetailUi,
    closed: Boolean,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier =
            modifier
                .size(LOGO)
                .shadow(elevation = 6.dp, shape = CircleShape)
                .background(MaterialTheme.colorScheme.primaryContainer, CircleShape)
                .border(3.dp, Color.White, CircleShape)
                .clip(CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        // Decorativo a propósito: el nombre está al lado, y un contentDescription lo haría sonar dos veces.
        BusinessMonogram(
            name = business.name,
            accent = business.accent,
            closed = closed,
            modifier = Modifier.fillMaxSize(),
            textStyle = MaterialTheme.typography.headlineSmall,
        )
        business.logoUrl?.let {
            AsyncImage(
                model = it,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

/** El título de una sección de la carta, de 18 sp, con cuántos productos tiene al lado. */
@Composable
internal fun CategoryHeader(category: MenuCategoryUi) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(
            modifier = Modifier.semantics(mergeDescendants = true) { heading() },
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(text = category.name, style = MaterialTheme.typography.titleLarge)
            Text(
                text =
                    pluralStringResource(
                        R.plurals.business_category_count,
                        category.items.size,
                        category.items.size,
                    ),
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(bottom = 2.dp),
            )
        }
        category.blurb?.let {
            Text(
                text = it,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
