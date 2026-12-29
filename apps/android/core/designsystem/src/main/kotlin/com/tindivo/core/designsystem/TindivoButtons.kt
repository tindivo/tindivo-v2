package com.tindivo.core.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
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
 * Bordes de la app. En reposo, ninguno oscuro: un control se reconoce por su relleno y, si hace falta, por la línea
 * [subtle]. Jesús lo pidió para las notas y «Agregar más» (2026-12-29); como regla general es rediseño delegado, pendiente
 * de su visto bueno. Lo elegido ([selected]) lleva el naranja y va con el relleno `primaryContainer`; el campo donde se
 * escribe, [focused]. Ninguna pantalla escribe un grosor suyo: usa [Modifier.border] con estos valores.
 */
object TindivoBorder {
    val width: Dp = 1.dp

    /** El borde de reposo de una tarjeta, una ficha o un control: se nota apenas. */
    val subtle: BorderStroke
        @Composable get() = BorderStroke(width, MaterialTheme.colorScheme.outlineVariant)

    /** El borde de lo elegido. */
    val selected: BorderStroke
        @Composable get() = BorderStroke(width, MaterialTheme.colorScheme.primary)

    /** El campo que tiene el foco. */
    val focused: BorderStroke
        @Composable get() = BorderStroke(StrongWidth, MaterialTheme.colorScheme.primary)

    /** El campo con un error. */
    val error: BorderStroke
        @Composable get() = BorderStroke(StrongWidth, MaterialTheme.colorScheme.error)
}

private val StrongWidth = 1.5.dp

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
            ButtonDefaults.buttonColors(
                containerColor = if (pressed) TindivoColors.primaryPressed else scheme.primary,
                disabledContainerColor = scheme.surfaceVariant,
                disabledContentColor = TindivoColors.textMuted,
            )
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
 * La alternativa al botón principal: relleno gris suave, sin contorno, letra en tinta y 48 dp de alto, para que se vea
 * que es la segunda opción («Cancelar», «Cambiar dirección»). Con letra grande crece en vez de cortarse.
 */
@Composable
fun TindivoSecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    tone: SoftTone = SoftTone.Neutral,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        colors = softColors(tone),
        contentPadding = SecondaryPadding,
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = TindivoSpacing.secondaryButtonHeight),
    ) {
        ButtonLabel(text = text, icon = null, maxLines = 2)
    }
}

/** El tono de un botón suave. */
enum class SoftTone {
    /** Gris: una acción de apoyo («Copiar», «Ver QR»). */
    Neutral,

    /** Rojo sutil: borra algo, pero no es la acción de la pantalla («Vaciar»). */
    Danger,
}

/**
 * Un botón corto, del ancho de su texto: relleno suave del [tone], sin contorno. Se ven 40 dp y se tocan 48. Para las
 * acciones de apoyo dentro de una tarjeta o al pie de una lista.
 */
@Composable
fun TindivoSoftButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    tone: SoftTone = SoftTone.Neutral,
    icon: ImageVector? = null,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        colors = softColors(tone),
        contentPadding = SoftPadding,
        modifier = modifier.heightIn(min = TindivoSpacing.chipHeight),
    ) {
        ButtonLabel(text = text, icon = icon, maxLines = 1)
    }
}

@Composable
private fun softColors(tone: SoftTone): ButtonColors {
    val danger = tone == SoftTone.Danger
    return ButtonDefaults.buttonColors(
        containerColor = if (danger) MaterialTheme.colorScheme.errorContainer else TindivoColors.fill,
        contentColor = if (danger) Palette.DangerDeep else MaterialTheme.colorScheme.onSurface,
        disabledContainerColor = MaterialTheme.colorScheme.surfaceVariant,
        disabledContentColor = TindivoColors.textMuted,
    )
}

@Composable
private fun ButtonLabel(
    text: String,
    icon: ImageVector?,
    maxLines: Int,
) {
    if (icon != null) {
        Icon(imageVector = icon, contentDescription = null, modifier = Modifier.size(ButtonIconSize))
        Spacer(modifier = Modifier.width(TindivoSpacing.tight))
    }
    Text(
        text = text,
        style = MaterialTheme.typography.labelLarge,
        textAlign = TextAlign.Center,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
    )
}

private val SecondaryPadding = PaddingValues(horizontal = 20.dp, vertical = 8.dp)
private val SoftPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)

/**
 * El botón principal que puede llevar un importe a la derecha («Continuar», «S/ 58.50»). Sin [amount] el texto va
 * centrado. Con letra grande el texto pasa a dos líneas y el botón crece; el importe nunca se parte. TalkBack lee
 * [description], la frase entera.
 */
@Composable
fun TindivoAmountButton(
    text: String,
    amount: String?,
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val scheme = MaterialTheme.colorScheme
    val interaction = remember { MutableInteractionSource() }
    val pressed = interaction.collectIsPressedAsState().value
    val container =
        when {
            !enabled -> scheme.surfaceVariant
            pressed -> TindivoColors.primaryPressed
            else -> scheme.primary
        }
    Surface(
        onClick = onClick,
        enabled = enabled,
        interactionSource = interaction,
        shape = CircleShape,
        color = container,
        contentColor = if (enabled) scheme.onPrimary else TindivoColors.textMuted,
        modifier =
            modifier
                .fillMaxWidth()
                .heightIn(min = TindivoSpacing.primaryButtonHeight)
                .clearAndSetSemantics {
                    contentDescription = description
                    role = Role.Button
                    // Al borrar la semántica se va también la acción que puso Surface: sin esto TalkBack lee el botón y
                    // no lo puede activar.
                    if (enabled) {
                        onClick {
                            onClick()
                            true
                        }
                    } else {
                        disabled()
                    }
                },
    ) {
        Row(
            modifier = Modifier.padding(horizontal = TindivoSpacing.section, vertical = TindivoSpacing.tight),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
        ) {
            val style = MaterialTheme.typography.titleLarge
            Text(
                text = text,
                style = style,
                textAlign = if (amount == null) TextAlign.Center else TextAlign.Start,
                modifier = Modifier.weight(1f),
            )
            amount?.let { Text(text = it, style = style, maxLines = 1, softWrap = false) }
        }
    }
}

/**
 * Acción de texto, sin fondo ni borde («Ver todo», «Reintentar» dentro de una fila). La letra es el naranja para texto
 * ([TindivoColors.brandText]), no el de los botones, para que se lea sobre blanco y crema.
 *
 * Con [destructive] la letra es el rojo hondo `#991B1B` (7,8:1 sobre el fondo y 7,3:1 sobre el gris de las tarjetas):
 * el rojo de error `#DC2626` no llega a 4,5:1 sobre ese gris. [icon] es opcional y va antes del texto.
 *
 * Con [flush] la letra empieza donde empieza el texto de la tarjeta, sin la sangría del botón: para una acción que cierra
 * un bloque alineado a la izquierda.
 */
@Composable
fun TindivoTextButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    destructive: Boolean = false,
    icon: ImageVector? = null,
    flush: Boolean = false,
) {
    TextButton(
        onClick = onClick,
        enabled = enabled,
        contentPadding = if (flush) FlushPadding else ButtonDefaults.TextButtonContentPadding,
        colors =
            ButtonDefaults.textButtonColors(
                contentColor = if (destructive) Palette.DangerDeep else TindivoColors.brandText,
            ),
        modifier = modifier.heightIn(min = TindivoSpacing.touchTarget),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) {
                Icon(imageVector = icon, contentDescription = null, modifier = Modifier.size(ButtonIconSize))
                Spacer(modifier = Modifier.width(TindivoSpacing.tight))
            }
            Text(text = text, style = MaterialTheme.typography.labelLarge)
        }
    }
}

private val ButtonIconSize = 18.dp

private val FlushPadding = PaddingValues(end = TindivoSpacing.screen)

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
            TindivoAmountButton(
                text = "Continuar",
                amount = "S/ 58.50",
                description = "Continuar, S/ 58.50",
                onClick = {},
                modifier = Modifier.padding(top = TindivoSpacing.item),
            )
            TindivoSoftButton(text = "Copiar", onClick = {}, modifier = Modifier.padding(top = TindivoSpacing.item))
            TindivoSoftButton(text = "Vaciar", onClick = {}, tone = SoftTone.Danger, icon = TindivoIcons.Delete)
            TindivoTextButton(text = "Ver todo", onClick = {}, modifier = Modifier.padding(top = TindivoSpacing.item))
        }
    }
}
