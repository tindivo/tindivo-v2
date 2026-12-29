package com.tindivo.core.designsystem

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp

/**
 * El único formato de aviso dentro de una pantalla: relleno del tono, sin contorno ni sombra, texto de 14/20. TalkBack lo
 * anuncia al aparecer.
 */
@Composable
fun TindivoNotice(
    text: String,
    modifier: Modifier = Modifier,
    tone: NoticeTone = NoticeTone.Neutral,
) {
    val scheme = MaterialTheme.colorScheme
    val (container, content) =
        when (tone) {
            NoticeTone.Neutral -> scheme.surfaceVariant to scheme.onSurface
            NoticeTone.Warning -> TindivoColors.warningContainer to TindivoColors.onWarningContainer
            NoticeTone.Danger -> scheme.errorContainer to scheme.onErrorContainer
        }
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = container,
        contentColor = content,
        modifier = modifier.fillMaxWidth(),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodyMedium,
            modifier =
                Modifier
                    .padding(horizontal = TindivoSpacing.screen, vertical = TindivoSpacing.item)
                    .semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
}

private val BottomBarShape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)

/** La barra fija de abajo con la acción de la pantalla: blanca, esquinas de hoja y sombra suave. */
@Composable
fun TindivoBottomBar(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerLowest,
        shape = BottomBarShape,
        shadowElevation = 12.dp,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            modifier =
                Modifier
                    .navigationBarsPadding()
                    .padding(horizontal = TindivoSpacing.screen, vertical = TindivoSpacing.item),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.tight),
        ) {
            content()
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun TindivoNoticePreview() {
    TindivoTheme {
        Column(
            modifier = Modifier.padding(TindivoSpacing.screen),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.tight),
        ) {
            NoticeTone.entries.forEach { TindivoNotice(text = "Revisa el total antes de confirmar.", tone = it) }
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun TindivoBottomBarPreview() {
    TindivoTheme { TindivoBottomBar { TindivoPrimaryButton(text = "Continuar", onClick = {}) } }
}
