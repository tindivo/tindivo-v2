package com.tindivo.customer.feature.orders

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoRow
import com.tindivo.core.designsystem.TindivoRowSupport
import com.tindivo.core.designsystem.TindivoRowTitle
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.customer.R

@Composable
internal fun OrderHeadlineBlock(
    headline: OrderHeadline,
    driver: DriverUi? = null,
) {
    Column(verticalArrangement = Arrangement.spacedBy(TindivoSpacing.tight)) {
        when (headline) {
            is OrderHeadline.Progress -> {
                // El motorizado marcó «Llegué»: el titular lo dice con su nombre y el subtítulo pide salir (CUS-TRK-021).
                val arrived = headline.hero == OrderHero.OnTheWay && driver?.atDoor == true
                val firstName = if (arrived) driverFirstName(driver?.name) else null
                Text(
                    text =
                        when {
                            firstName != null -> stringResource(R.string.order_driver_arrived_title, firstName)
                            arrived -> stringResource(R.string.order_driver_arrived_anonymous)
                            else -> stringResource(headline.hero.titleRes())
                        },
                    style = MaterialTheme.typography.headlineSmall,
                    modifier = Modifier.semantics { heading() },
                )
                val subtitle = if (arrived) R.string.order_driver_arrived_sub else headline.hero.subtitleRes()
                subtitle?.let { TindivoRowSupport(stringResource(it)) }
            }

            is OrderHeadline.Cancelled -> {
                Text(
                    text = stringResource(R.string.order_cancelled_eyebrow),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                )
                Text(
                    text = stringResource(headline.copy.titleRes()),
                    style = MaterialTheme.typography.headlineSmall,
                    modifier = Modifier.semantics { heading() },
                )
                val pill = headline.copy.nothingCharged(headline.mayHavePaid)
                if (pill) {
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.tertiaryContainer,
                        contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                    ) {
                        Text(
                            text = stringResource(R.string.order_cancel_nothing_charged),
                            style = MaterialTheme.typography.labelLarge,
                            modifier =
                                Modifier.padding(horizontal = TindivoSpacing.item, vertical = TindivoSpacing.hairline),
                        )
                    }
                }
                Text(
                    text = stringResource(headline.copy.bodyRes(headline.alreadyPaid, headline.mayHavePaid, pill)),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/**
 * Los cuatro pasos como barras: naranja lo alcanzado, gris muy claro lo que falta y, debajo, el nombre de cada paso con
 * el actual en negrita. Los alcanzados van marcados como seleccionados para el lector de pantalla. Con letra grande en un
 * teléfono angosto, los cuatro nombres se achican juntos antes de partir una palabra ([stepLabelStyle]).
 */
@Composable
internal fun OrderSteps(
    phase: OrderPhase,
    isPickup: Boolean,
) {
    val reachedIndex =
        when (phase) {
            is OrderPhase.Active -> phase.step.ordinal
            OrderPhase.Delivered -> TrackingStep.Delivered.ordinal
            else -> -1
        }
    val scheme = MaterialTheme.colorScheme
    val labels = TrackingStep.entries.map { stringResource(it.labelRes(isPickup)) }
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val style = stepLabelStyle(labels, width = (maxWidth - STEP_GAP * (labels.size - 1)) / labels.size)
        Row(horizontalArrangement = Arrangement.spacedBy(STEP_GAP)) {
            TrackingStep.entries.forEach { step ->
                val reached = step.ordinal <= reachedIndex
                val current = step.ordinal == reachedIndex
                Column(
                    modifier = Modifier.weight(1f).semantics(mergeDescendants = true) { selected = reached },
                    verticalArrangement = Arrangement.spacedBy(STEP_GAP),
                ) {
                    Box(
                        modifier =
                            Modifier
                                .fillMaxWidth()
                                .height(STEP_BAR)
                                .background(if (reached) scheme.primary else scheme.outlineVariant, CircleShape),
                    )
                    Text(
                        text = labels[step.ordinal],
                        style = style,
                        fontWeight = if (current) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (current) scheme.onSurface else scheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

/** El mayor tamaño, hasta `labelMedium`, con el que ninguna palabra de [labels] se parte en una columna de [width]. */
@Composable
private fun stepLabelStyle(
    labels: List<String>,
    width: Dp,
): TextStyle {
    val base = MaterialTheme.typography.labelMedium
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(labels, width, base, measurer, density) {
        val room = with(density) { width.toPx() }
        val words = labels.flatMap { it.split(' ') }
        generateSequence(base.fontSize.value) { it - STEP_LABEL_STEP }
            .takeWhile { it >= STEP_LABEL_MIN }
            .map { base.copy(fontSize = it.sp) }
            .firstOrNull { style -> words.all { measurer.measure(it, style).size.width <= room } }
            ?: base.copy(fontSize = STEP_LABEL_MIN.sp)
    }
}

private val STEP_GAP = 6.dp
private val STEP_BAR = 4.dp
private const val STEP_LABEL_STEP = 0.25f

// Excepción declarada al mínimo de 11 sp: solo se llega aquí con letra grande o pantalla muy angosta, donde sp ya crece.
private const val STEP_LABEL_MIN = 6f

/** Quién trae el pedido: su nombre completo. Que llegó lo dice el titular. Ningún dato de contacto. */
@Composable
internal fun DriverRow(driver: DriverUi) {
    TindivoRow(icon = TindivoIcons.Person) {
        TindivoRowTitle(driver.name)
        TindivoRowSupport(stringResource(R.string.order_driver_label))
    }
}
