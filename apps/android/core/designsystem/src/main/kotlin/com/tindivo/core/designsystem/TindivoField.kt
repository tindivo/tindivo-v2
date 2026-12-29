package com.tindivo.core.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.tooling.preview.Preview

/**
 * El campo de texto de la app: relleno gris suave con la etiqueta dentro, 56 dp como mínimo y sin contorno oscuro. El
 * naranja aparece al escribir y el rojo si hay error. La línea fina de reposo está para que se note también sobre el fondo
 * de la página. Quitar el borde negro de las notas lo decidió Jesús (2026-12-29); llevarlo a todos los campos es rediseño
 * delegado, pendiente de su visto bueno.
 *
 * Quien lo usa pone la semántica del error (`Modifier.semantics { error(…) }`), porque solo él sabe el mensaje.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TindivoField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    isError: Boolean = false,
    label: String? = null,
    placeholder: String? = null,
    prefix: String? = null,
    leadingIcon: (@Composable () -> Unit)? = null,
    trailingIcon: (@Composable () -> Unit)? = null,
    supportingText: (@Composable () -> Unit)? = null,
    singleLine: Boolean = false,
    minLines: Int = 1,
    maxLines: Int = if (singleLine) 1 else Int.MAX_VALUE,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    interactionSource: MutableInteractionSource = remember { MutableInteractionSource() },
    shape: Shape = MaterialTheme.shapes.medium,
) {
    val scheme = MaterialTheme.colorScheme
    val colors = fieldColors()
    val border =
        when {
            isError -> TindivoBorder.error
            interactionSource.collectIsFocusedAsState().value -> TindivoBorder.focused
            else -> TindivoBorder.subtle
        }
    val ink = if (enabled) scheme.onSurface else scheme.onSurfaceVariant
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.fillMaxWidth().defaultMinSize(minHeight = TindivoSpacing.primaryButtonHeight),
        enabled = enabled,
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = ink),
        cursorBrush = SolidColor(if (isError) scheme.error else scheme.primary),
        visualTransformation = visualTransformation,
        keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions,
        interactionSource = interactionSource,
        singleLine = singleLine,
        minLines = minLines,
        maxLines = maxLines,
        decorationBox = { inner ->
            TextFieldDefaults.DecorationBox(
                value = value,
                innerTextField = inner,
                enabled = enabled,
                singleLine = singleLine,
                visualTransformation = visualTransformation,
                interactionSource = interactionSource,
                isError = isError,
                label = label?.let { { Text(text = it) } },
                placeholder = placeholder?.let { { Text(text = it) } },
                prefix = prefix?.let { { Text(text = it) } },
                leadingIcon = leadingIcon,
                trailingIcon = trailingIcon,
                supportingText = supportingText,
                shape = shape,
                colors = colors,
                container = {
                    Box(modifier = Modifier.background(scheme.surfaceVariant, shape).border(border, shape))
                },
            )
        },
    )
}

@Composable
private fun fieldColors(): TextFieldColors {
    val scheme = MaterialTheme.colorScheme
    return TextFieldDefaults.colors(
        focusedLabelColor = TindivoColors.brandText,
        unfocusedLabelColor = scheme.onSurfaceVariant,
        disabledLabelColor = TindivoColors.textMuted,
        focusedPlaceholderColor = TindivoColors.textMuted,
        unfocusedPlaceholderColor = TindivoColors.textMuted,
    )
}

@Preview(showBackground = true, backgroundColor = 0xFFFFFFFF)
@Composable
private fun TindivoFieldPreview() {
    TindivoTheme {
        Column(
            modifier = Modifier.padding(TindivoSpacing.screen),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
        ) {
            TindivoField(value = "", onValueChange = {}, label = "Nota para el motorizado")
            TindivoField(value = "Toca el timbre", onValueChange = {}, label = "Nota para el motorizado")
            TindivoField(
                value = "98",
                onValueChange = {},
                label = "Celular",
                isError = true,
                supportingText = { Text("Escribe los 9 dígitos") },
            )
        }
    }
}
