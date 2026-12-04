package com.tindivo.core.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Tamaño y trazo del indicador de carga dentro de un botón: cabe en la línea de la etiqueta. */
private val ButtonSpinnerSize = 20.dp
private val ButtonSpinnerStroke = 2.dp

/** Lo mínimo a lo que se achica la etiqueta del botón principal antes de cortarse. */
private val ButtonMinFontSize = 14.sp

/**
 * Bordes de la app: un solo grosor (1 dp) y dos colores. Lo habitual es el sutil ([subtle], `outlineVariant`); el
 * elegido ([selected]) lleva el naranja y va con el relleno `primaryContainer`. Ninguna pantalla escribe un grosor
 * suyo: usa [Modifier.border] con estos valores.
 */
object TindivoBorder {
    val width: Dp = 1.dp

    /** El borde de reposo de una tarjeta, una ficha o un control: se nota apenas. */
    val subtle: BorderStroke
        @Composable get() = BorderStroke(width, MaterialTheme.colorScheme.outlineVariant)

    /** El borde de lo elegido. */
    val selected: BorderStroke
        @Composable get() = BorderStroke(width, MaterialTheme.colorScheme.primary)
}

/**
 * El botón principal de una pantalla: píldora `#C2410C` de ancho completo, etiqueta blanca en `titleLarge` (18/24, el token `cta`).
 *
 * Con [loading] la etiqueta se oculta (sin cambiar el tamaño del botón) y en su lugar gira un indicador; el botón deja
 * de responder, conserva su color y TalkBack sigue leyendo la etiqueta, anuncia que está en curso y que no se puede
 * tocar. Así una segunda pulsación no repite la acción mientras la primera no termina.
 */
@Composable
fun TindivoPrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
) {
    val scheme = MaterialTheme.colorScheme
    val interaction = remember { MutableInteractionSource() }
    val pressed = interaction.collectIsPressedAsState().value
    val colors =
        if (loading) {
            ButtonDefaults.buttonColors(
                disabledContainerColor = scheme.primary,
                disabledContentColor = scheme.onPrimary,
            )
        } else {
            // Presionado: `primaryPressed` (#9A3412). Material no lo da; se deriva del estado de la interacción.
            ButtonDefaults.buttonColors(containerColor = if (pressed) TindivoColors.primaryPressed else scheme.primary)
        }
    Button(
        onClick = onClick,
        interactionSource = interaction,
        enabled = enabled && !loading,
        colors = colors,
        modifier =
            modifier
                .fillMaxWidth()
                .height(TindivoSpacing.primaryButtonHeight)
                .semantics { liveRegion = LiveRegionMode.Polite },
    ) {
        Box(contentAlignment = Alignment.Center) {
            // Con letra grande una etiqueta larga («Completa 1 opción») ya no cabe en una línea: se achica hasta 14 sp
            // antes de cortarse con «…». Si cabe, sale a su tamaño de siempre.
            val style = MaterialTheme.typography.titleLarge
            Text(
                text = text,
                style = style,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                autoSize = TextAutoSize.StepBased(minFontSize = ButtonMinFontSize, maxFontSize = style.fontSize),
                modifier = Modifier.alpha(if (loading) 0f else 1f),
            )
            if (loading) {
                CircularProgressIndicator(
                    modifier = Modifier.size(ButtonSpinnerSize),
                    color = scheme.onPrimary,
                    strokeWidth = ButtonSpinnerStroke,
                )
            }
        }
    }
}

/**
 * La alternativa al botón principal: mismo tamaño, sin relleno, con contorno y letra en tinta. Para la segunda opción
 * de una pantalla («Cancelar», «Cambiar dirección»).
 */
@Composable
fun TindivoSecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        border = BorderStroke(TindivoBorder.width, MaterialTheme.colorScheme.outline),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
        modifier =
            modifier
                .fillMaxWidth()
                .height(TindivoSpacing.primaryButtonHeight),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * Acción de texto, sin fondo ni borde («Ver todo», «Reintentar» dentro de una fila). La letra es el naranja para texto
 * ([TindivoColors.brandText]), no el de los botones, para que se lea sobre blanco y crema.
 *
 * Con [destructive] la letra es el rojo hondo `#991B1B` (7,8:1 sobre el fondo y 7,3:1 sobre el gris de las tarjetas):
 * el rojo de error `#DC2626` no llega a 4,5:1 sobre ese gris. [icon] es opcional y va antes del texto.
 */
@Composable
fun TindivoTextButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    destructive: Boolean = false,
    icon: ImageVector? = null,
) {
    TextButton(
        onClick = onClick,
        enabled = enabled,
        colors =
            ButtonDefaults.textButtonColors(
                contentColor = if (destructive) Palette.DangerDeep else TindivoColors.brandText,
            ),
        modifier = modifier.heightIn(min = TindivoSpacing.touchTarget),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) {
                Icon(imageVector = icon, contentDescription = null, modifier = Modifier.size(TextButtonIconSize))
                Spacer(modifier = Modifier.width(TextButtonIconGap))
            }
            Text(text = text, style = MaterialTheme.typography.labelLarge)
        }
    }
}

private val TextButtonIconSize = 18.dp
private val TextButtonIconGap = 8.dp

@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun TindivoButtonsPreview() {
    TindivoTheme {
        Column(modifier = Modifier.padding(TindivoSpacing.screen)) {
            TindivoPrimaryButton(text = "Confirmar pedido", onClick = {})
            TindivoPrimaryButton(
                text = "Confirmar pedido",
                onClick = {},
                loading = true,
                modifier = Modifier.padding(top = TindivoSpacing.item),
            )
            TindivoPrimaryButton(
                text = "Confirmar pedido",
                onClick = {},
                enabled = false,
                modifier = Modifier.padding(top = TindivoSpacing.item),
            )
            TindivoSecondaryButton(
                text = "Cambiar dirección",
                onClick = {},
                modifier = Modifier.padding(top = TindivoSpacing.item),
            )
            TindivoTextButton(text = "Ver todo", onClick = {}, modifier = Modifier.padding(top = TindivoSpacing.item))
        }
    }
}
