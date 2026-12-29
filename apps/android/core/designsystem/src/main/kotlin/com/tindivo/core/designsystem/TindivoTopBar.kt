package com.tindivo.core.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp

private val BarHeight = 64.dp

/**
 * La única cabecera de la app: volver, el título (encabezado para TalkBack) y, si hace falta, una línea de apoyo. Va del
 * color de la página; con [scrolled] (hay contenido pasando por debajo) aparece una línea fina que la separa.
 *
 * [onBack] `null` es la raíz de una pestaña: no hay a dónde volver y el título se alinea al margen.
 */
@Composable
fun TindivoTopBar(
    title: String,
    backLabel: String,
    onBack: (() -> Unit)?,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    scrolled: Boolean = false,
    backEnabled: Boolean = true,
) {
    Column(modifier = modifier.background(MaterialTheme.colorScheme.background).statusBarsPadding()) {
        Row(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = BarHeight)
                    .padding(
                        start = if (onBack == null) TindivoSpacing.screen else TindivoSpacing.hairline,
                        end = TindivoSpacing.screen,
                        top = TindivoSpacing.tight,
                        bottom = TindivoSpacing.tight,
                    ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (onBack != null) {
                IconButton(
                    onClick = onBack,
                    enabled = backEnabled,
                    modifier = Modifier.padding(end = TindivoSpacing.hairline).size(TindivoSpacing.touchTarget),
                ) {
                    Icon(TindivoIcons.ArrowBack, contentDescription = backLabel)
                }
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.onBackground,
                    modifier = Modifier.semantics { heading() },
                )
                subtitle?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        HorizontalDivider(color = if (scrolled) MaterialTheme.colorScheme.outlineVariant else Color.Transparent)
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun TindivoTopBarPreview() {
    TindivoTheme {
        Column {
            TindivoTopBar(title = "Mi bolsa", subtitle = "La Florencia", backLabel = "Volver", onBack = {})
            TindivoTopBar(title = "Entregas", backLabel = "Volver", onBack = null, scrolled = true)
        }
    }
}
