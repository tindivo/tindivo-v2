package com.tindivo.customer.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.customer.R

private val ARTICLES_AND_LINKS = setOf("el", "la", "los", "las", "de", "del", "y")
private const val MONOGRAM_LETTERS = 2
private const val ACCENT_TINT = 0.14f
private const val MARK_RATIO = 0.9f

/**
 * Las iniciales del negocio: las dos primeras palabras que empiezan por letra o dígito, sin artículos ni «de», «del»
 * ni «y» (sin distinguir mayúsculas), en mayúscula. «La Florencia E2E» es «FE»; sin ninguna palabra, cadena vacía.
 */
internal fun monogramOf(name: String): String =
    name
        .split(Regex("\\s+"))
        .filter { it.isNotEmpty() && it.lowercase() !in ARTICLES_AND_LINKS && it.first().isLetterOrDigit() }
        .take(MONOGRAM_LETTERS)
        .joinToString("") { it.first().uppercase() }

/**
 * El lugar del logo de un negocio que no tiene: sus iniciales sobre el color propio del negocio ([accent], al 14 %
 * sobre la superficie; sin él, `primaryContainer`). Cerrado va en grises. Sin iniciales posibles, el isotipo. Decorativo:
 * el nombre ya se lee al lado.
 */
@Composable
internal fun BusinessMonogram(
    name: String,
    accent: Long?,
    closed: Boolean,
    modifier: Modifier = Modifier,
    textStyle: TextStyle = MaterialTheme.typography.titleLarge,
) {
    val scheme = MaterialTheme.colorScheme
    val background =
        when {
            closed -> TindivoColors.border
            accent != null -> Color(accent).copy(alpha = ACCENT_TINT).compositeOver(scheme.surface)
            else -> scheme.primaryContainer
        }
    val letters = monogramOf(name)
    Box(
        modifier = modifier.background(background).clearAndSetSemantics { },
        contentAlignment = Alignment.Center,
    ) {
        if (letters.isEmpty()) {
            Image(
                bitmap = ImageBitmap.imageResource(R.drawable.ic_tindivo_isotipo),
                contentDescription = null,
                modifier = Modifier.fillMaxHeight(MARK_RATIO / 2).aspectRatio(MARK_RATIO),
            )
        } else {
            Text(
                text = letters,
                style = textStyle,
                fontWeight = FontWeight.Bold,
                color = if (closed) scheme.onSurfaceVariant else TindivoColors.brandText,
            )
        }
    }
}
