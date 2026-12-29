package com.tindivo.core.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val RowHeight = 64.dp
private val RowIconSize = 24.dp
private val MarkSize = 24.dp

/** En sp: crece con la letra, y «1×» sigue alineado con «2×». */
private val QuantityWidth = 20.sp
private val MarkCheckSize = 16.dp
private val MarkRing = 1.5.dp

/**
 * Fila de datos: el dato ([TindivoRowTitle]), su apoyo ([TindivoRowSupport]) y, a la derecha, la [action] en naranja. El
 * [icon] va suelto, sin recuadro, y solo si ahorra leer; [leading] es para un dibujo propio y [trailing], para un importe.
 * Con [onClick] la fila entera es el botón.
 */
@Composable
fun TindivoRow(
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    action: String? = null,
    onClick: (() -> Unit)? = null,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val clickable = if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = RowHeight)
                .then(clickable)
                .padding(horizontal = TindivoSpacing.screen, vertical = TindivoSpacing.item),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
    ) {
        leading?.invoke()
        if (icon != null) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(RowIconSize),
            )
        }
        Column(modifier = Modifier.weight(1f), content = content)
        if (action != null) {
            Text(text = action, style = MaterialTheme.typography.labelLarge, color = TindivoColors.brandText)
        }
        trailing?.invoke()
    }
}

/** El dato de una fila: 16/24, medio. */
@Composable
fun TindivoRowTitle(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyLarge,
        fontWeight = FontWeight.Medium,
        color = color,
        modifier = modifier,
    )
}

/** El título de una sección, encima de su tarjeta: 18/24. Es encabezado para que TalkBack salte a él. */
@Composable
fun TindivoSectionTitle(
    text: String,
    modifier: Modifier = Modifier,
) {
    Text(text = text, style = MaterialTheme.typography.titleLarge, modifier = modifier.semantics { heading() })
}

/** El apoyo de una fila o de un título: 14/20 en tinta suave. */
@Composable
fun TindivoRowSupport(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
) {
    Text(text = text, style = MaterialTheme.typography.bodyMedium, color = color, modifier = modifier)
}

/** La acción que pide una fila a la que le falta algo («Agregar dirección»): debajo de su texto, para no estrecharlo. */
@Composable
fun TindivoRowAction(
    text: String,
    modifier: Modifier = Modifier,
) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelLarge,
        color = TindivoColors.brandText,
        modifier = modifier.padding(top = TindivoSpacing.hairline),
    )
}

/**
 * La línea fina que separa dos filas de una misma tarjeta, con el margen de la tarjeta. Con [visible] en falso ocupa lo
 * mismo sin pintarse: junto a una fila elegida ya separa el fondo crema.
 */
@Composable
fun TindivoRowDivider(
    modifier: Modifier = Modifier,
    visible: Boolean = true,
) {
    HorizontalDivider(
        modifier = modifier.padding(horizontal = TindivoSpacing.screen),
        color = if (visible) MaterialTheme.colorScheme.outlineVariant else Color.Transparent,
    )
}

/**
 * Una opción de una lista de elegir una. Mide lo mismo elegida o no: lo elegido se marca con el fondo crema y el visto
 * en su círculo, nunca solo con el color. Apagada sigue a la vista, con su motivo en [support]. Para TalkBack es un botón
 * de radio. Va dentro de una [TindivoCard] o de una hoja, con [TindivoRowDivider] entre filas.
 */
@Composable
fun TindivoChoiceRow(
    selected: Boolean,
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    support: String? = null,
    leading: (@Composable () -> Unit)? = null,
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = RowHeight)
                .background(if (selected) scheme.primaryContainer else Color.Transparent)
                .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
                .padding(horizontal = TindivoSpacing.screen, vertical = TindivoSpacing.item),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
    ) {
        leading?.invoke()
        Column(modifier = Modifier.weight(1f)) {
            TindivoRowTitle(text = title, color = if (enabled) scheme.onSurface else scheme.onSurfaceVariant)
            support?.let { TindivoRowSupport(text = it) }
        }
        TindivoSelectMark(selected = selected, enabled = enabled)
    }
}

/** El círculo de lo elegido: naranja con el visto, o un aro si no lo está. Decorativo: el estado lo dice la fila. */
@Composable
fun TindivoSelectMark(
    selected: Boolean,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val scheme = MaterialTheme.colorScheme
    if (!selected) {
        val ring = if (enabled) scheme.outline else scheme.outlineVariant
        Box(modifier = modifier.size(MarkSize).border(MarkRing, ring, CircleShape))
        return
    }
    Box(
        modifier = modifier.size(MarkSize).background(scheme.primary, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            TindivoIcons.Check,
            contentDescription = null,
            tint = scheme.onPrimary,
            modifier = Modifier.size(MarkCheckSize),
        )
    }
}

/**
 * Una fila de importe: la etiqueta y su importe, del mismo tamaño. Solo el [total] va en negrita (18/24): es la cifra
 * que importa. El importe nunca se parte. [struckAmount] es el que ya no se cobra: va tachado, antes del importe.
 */
@Composable
fun TindivoAmountRow(
    label: String,
    amount: String,
    modifier: Modifier = Modifier,
    total: Boolean = false,
    struckAmount: String? = null,
    amountModifier: Modifier = Modifier,
) {
    val style = if (total) MaterialTheme.typography.titleLarge else MaterialTheme.typography.bodyLarge
    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
    ) {
        Text(
            text = label,
            style = style,
            color = if (total) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
        )
        struckAmount?.let {
            Text(
                text = it,
                style = style,
                color = TindivoColors.textMuted,
                textDecoration = TextDecoration.LineThrough,
                maxLines = 1,
                softWrap = false,
            )
        }
        Text(text = amount, style = style, maxLines = 1, softWrap = false, modifier = amountModifier)
    }
}

/** Un plato del pedido: «2× nombre», su importe a la derecha y, debajo y alineados con el nombre, extras y nota. */
@Composable
fun TindivoItemRow(
    quantity: Int,
    name: String,
    amount: String?,
    details: List<String>,
    modifier: Modifier = Modifier,
) {
    val style = MaterialTheme.typography.bodyLarge
    Row(
        modifier = modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.tight),
    ) {
        Text(
            text = "$quantity×",
            style = style,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.widthIn(min = with(LocalDensity.current) { QuantityWidth.toDp() }),
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(text = name, style = style)
            details.forEach { TindivoRowSupport(it) }
        }
        amount?.let { Text(text = it, style = style, maxLines = 1, softWrap = false) }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun TindivoRowsPreview() {
    TindivoTheme {
        TindivoCard(modifier = Modifier.padding(TindivoSpacing.screen)) {
            TindivoRow(icon = TindivoIcons.Place, action = "Cambiar", onClick = {}) {
                TindivoRowTitle("Jr. Lima 214")
                TindivoRowSupport("Casa · Puerta verde")
            }
            TindivoRowDivider()
            TindivoChoiceRow(selected = true, title = "Efectivo", onClick = {})
            TindivoRowDivider()
            TindivoChoiceRow(selected = false, title = "Yape o Plin", onClick = {})
            TindivoRowDivider()
            Column(modifier = Modifier.padding(TindivoSpacing.screen)) {
                TindivoItemRow(
                    quantity = 2,
                    name = "1/4 de pollo",
                    amount = "S/ 45.00",
                    details = listOf("Arroz chaufa"),
                )
                TindivoAmountRow(label = "Subtotal", amount = "S/ 53.50")
                TindivoAmountRow(label = "Total", amount = "S/ 57.50", total = true)
            }
        }
    }
}
