package com.tindivo.core.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp

private val TrackPadding = 4.dp
private val SegmentPadding = 12.dp
private val SegmentIcon = 20.dp
private val ThumbShadow = 2.dp

/**
 * Elegir una de dos o tres vistas del mismo dato («Delivery» o «Recojo»). La elegida es la píldora blanca que sobresale
 * de la pista gris: se nota por su forma, no solo por el color. Para TalkBack son botones de radio de un grupo.
 *
 * El nombre nunca se parte: si con la letra grande no cabe entero junto a su dibujo, se queda el nombre solo.
 */
@Composable
fun TindivoSegments(
    options: List<SegmentOption>,
    selected: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val measurer = rememberTextMeasurer()
    val style = MaterialTheme.typography.titleMedium
    val widest = options.maxOf { measurer.measure(it.text, style, softWrap = false, maxLines = 1).size.width }
    val needed = with(LocalDensity.current) { widest.toDp() } + SegmentPadding * 2 + SegmentIcon + TindivoSpacing.tight
    BoxWithConstraints(modifier = modifier.fillMaxWidth()) {
        val showIcons = (maxWidth - TrackPadding * 2) / options.size >= needed
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .background(TindivoColors.fill, CircleShape)
                    .padding(TrackPadding)
                    .selectableGroup(),
        ) {
            options.forEachIndexed { index, option ->
                Segment(
                    option = option,
                    selected = index == selected,
                    showIcon = showIcons,
                    onClick = { onSelect(index) },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun Segment(
    option: SegmentOption,
    selected: Boolean,
    showIcon: Boolean,
    onClick: () -> Unit,
    modifier: Modifier,
) {
    val scheme = MaterialTheme.colorScheme
    val thumb =
        if (selected) {
            Modifier.shadow(ThumbShadow, CircleShape).background(scheme.surfaceContainerLowest)
        } else {
            Modifier.clip(CircleShape)
        }
    Row(
        modifier =
            modifier
                .heightIn(min = TindivoSpacing.touchTarget)
                .then(thumb)
                .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
                .padding(horizontal = SegmentPadding),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.tight, Alignment.CenterHorizontally),
    ) {
        if (showIcon) {
            Icon(
                imageVector = option.icon,
                contentDescription = null,
                tint = if (selected) TindivoColors.brandText else scheme.onSurfaceVariant,
                modifier = Modifier.size(SegmentIcon),
            )
        }
        Text(
            text = option.text,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            color = if (selected) scheme.onSurface else scheme.onSurfaceVariant,
        )
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun TindivoSegmentsPreview() {
    TindivoTheme {
        TindivoSegments(
            options =
                listOf(
                    SegmentOption("Delivery", TindivoIcons.LocalShipping),
                    SegmentOption("Recojo", TindivoIcons.Storefront),
                ),
            selected = 0,
            onSelect = {},
            modifier = Modifier.padding(TindivoSpacing.screen),
        )
    }
}
