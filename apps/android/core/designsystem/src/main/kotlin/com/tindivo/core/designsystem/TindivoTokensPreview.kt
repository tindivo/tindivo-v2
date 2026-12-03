package com.tindivo.core.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp

// El tema es solo claro (ver [TindivoTheme]): por eso estas vistas previas no tienen variante oscura.

/** Todos los iconos de [TindivoIcons], para ver de un vistazo que ninguno salió roto. */
@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun TindivoIconsPreview() {
    val iconos =
        listOf(
            TindivoIcons.ArrowBack,
            TindivoIcons.Search,
            TindivoIcons.Close,
            TindivoIcons.GridView,
            TindivoIcons.ErrorOutline,
            TindivoIcons.Inbox,
            TindivoIcons.Home,
            TindivoIcons.LocalShipping,
            TindivoIcons.Receipt,
            TindivoIcons.Person,
            TindivoIcons.ShoppingBag,
            TindivoIcons.ArrowForward,
            TindivoIcons.ChevronRight,
            TindivoIcons.Check,
            TindivoIcons.Replay,
            TindivoIcons.Edit,
            TindivoIcons.Chat,
            TindivoIcons.Description,
            TindivoIcons.Shield,
            TindivoIcons.Logout,
            TindivoIcons.Place,
            TindivoIcons.OpenInNew,
            TindivoIcons.Add,
            TindivoIcons.Remove,
            TindivoIcons.Delete,
            TindivoIcons.ExpandMore,
            TindivoIcons.Schedule,
            TindivoIcons.Phone,
            TindivoIcons.Work,
            TindivoIcons.Storefront,
        )
    TindivoTheme {
        FlowRow(
            modifier = Modifier.padding(TindivoSpacing.screen),
            horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
        ) {
            iconos.forEach { icono ->
                Icon(imageVector = icono, contentDescription = icono.name, modifier = Modifier.size(32.dp))
            }
        }
    }
}

/** Los colores sueltos de [TindivoColors], cada uno con su etiqueta (los degradados no entran). */
@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun TindivoColorsPreview() {
    val colores =
        listOf(
            "brand" to TindivoColors.brand,
            "brandText" to TindivoColors.brandText,
            "success" to TindivoColors.success,
            "warning" to TindivoColors.warning,
            "warningContainer" to TindivoColors.warningContainer,
            "onWarningContainer" to TindivoColors.onWarningContainer,
            "textMuted" to TindivoColors.textMuted,
            "primaryPressed" to TindivoColors.primaryPressed,
            "border" to TindivoColors.border,
            "shadow" to TindivoColors.shadow,
        )
    TindivoTheme {
        Column(
            modifier = Modifier.padding(TindivoSpacing.screen),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.tight),
        ) {
            colores.forEach { (nombre, color) -> MuestraDeColor(nombre, color) }
        }
    }
}

@Composable
private fun MuestraDeColor(
    nombre: String,
    color: Color,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item)) {
        Box(modifier = Modifier.size(24.dp).background(color))
        Text(text = nombre, style = MaterialTheme.typography.bodyMedium)
    }
}

/** La escala tipográfica de [TindivoTypography] con la fuente Geist. */
@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun TindivoTypographyPreview() {
    TindivoTheme {
        Column(
            modifier = Modifier.padding(TindivoSpacing.screen),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.tight),
        ) {
            val t = MaterialTheme.typography
            Text("Titular grande", style = t.headlineMedium)
            Text("Título grande", style = t.titleLarge)
            Text("Título mediano", style = t.titleMedium)
            Text("Cuerpo grande: tu pedido va en camino", style = t.bodyLarge)
            Text("Cuerpo mediano: S/ 24.50", style = t.bodyMedium)
            Text("Etiqueta grande", style = t.labelLarge)
        }
    }
}
