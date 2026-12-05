package com.tindivo.customer.feature.addresses

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * Capturas de «ubicación sin insistir»: la línea que explica para qué antes del primer diálogo y el enlace «Activar en
 * Ajustes» tras una negativa permanente. Los dos componentes reales, sobre la superficie del panel del mapa.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w390dp-h844dp-xhdpi")
class UbicacionCapturasTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun captura(
        nombre: String,
        contenido: @androidx.compose.runtime.Composable () -> Unit,
    ) {
        composeRule.setContent {
            TindivoTheme {
                Surface(color = MaterialTheme.colorScheme.surface) {
                    Column(modifier = Modifier.padding(16.dp)) { contenido() }
                }
            }
        }
        composeRule.onRoot().captureRoboImage("src/test/screenshots/ubicacion_${nombre}_390dp.png")
    }

    @Test
    fun `UBI-01 la linea que explica para que, antes del primer dialogo`() = captura("razon") { LocationReasonLine() }

    @Test
    fun `UBI-02 el enlace Activar en Ajustes tras una negativa permanente`() =
        captura("ajustes") { LocationSettingsLink(onClick = {}) }
}
