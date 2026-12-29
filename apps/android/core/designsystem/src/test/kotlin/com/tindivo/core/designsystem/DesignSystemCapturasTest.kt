package com.tindivo.core.designsystem

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * Capturas de los componentes públicos del módulo. Las referencias viven en `src/test/screenshots` y
 * `verifyRoborazziDebug` falla ante cualquier diferencia.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w390dp-h780dp-xxhdpi")
class DesignSystemCapturasTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun capturar(
        nombre: String,
        content: @Composable () -> Unit,
    ) {
        // Reloj quieto: el indicador que gira se captura siempre en su primer fotograma.
        composeRule.mainClock.autoAdvance = false
        composeRule.setContent { TindivoTheme { content() } }
        composeRule.onRoot().captureRoboImage("src/test/screenshots/$nombre.png")
    }

    @Test
    fun cargando() = capturar("estado_cargando") { LoadingState(label = "Cargando tus pedidos") }

    @Test
    fun vacio() =
        capturar("estado_vacio") {
            EmptyState(
                title = "Aún no tienes pedidos",
                body = "Cuando pidas algo, aquí verás cómo va.",
                actionLabel = "Ver negocios",
                onAction = {},
            )
        }

    @Test
    fun errorSinCuerpoConCodigo() =
        capturar("estado_error_sin_cuerpo") {
            ErrorState(
                title = "Algo salió mal. Inténtalo de nuevo.",
                retryLabel = "Reintentar",
                onRetry = {},
                detail = "Código: internal_error",
            )
        }

    @Test
    fun error() =
        capturar("estado_error") {
            ErrorState(
                title = "No pudimos cargar tus pedidos",
                body = "Revisa tu conexión e inténtalo de nuevo.",
                retryLabel = "Reintentar",
                onRetry = {},
            )
        }

    @Test
    fun botones() =
        capturar("botones") {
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
                TindivoTextButton(
                    text = "Ver todo",
                    onClick = {},
                    modifier = Modifier.padding(top = TindivoSpacing.item),
                )
            }
        }

    @Test
    fun tarjetas() =
        capturar("tarjetas") {
            Column(modifier = Modifier.padding(TindivoSpacing.screen)) {
                TindivoCard {
                    Text("Pollería El Buen Sabor", modifier = Modifier.padding(TindivoSpacing.screen))
                }
                TindivoCard(onClick = {}, modifier = Modifier.padding(top = TindivoSpacing.item)) {
                    Text("Ver pedido", modifier = Modifier.padding(TindivoSpacing.screen))
                }
            }
        }

    @Test
    fun filaDeEstado() =
        capturar("fila_de_estado") {
            StatusRow(label = "Servicio", value = "tindivo-api", modifier = Modifier.padding(TindivoSpacing.screen))
        }

    @Test
    fun botonesSuaves() =
        capturar("botones_suaves") {
            Pila {
                TindivoAmountButton(
                    text = "Continuar",
                    amount = "S/ 58.50",
                    description = "Continuar, S/ 58.50",
                    onClick = {},
                )
                TindivoSecondaryButton(text = "Eliminar dirección", onClick = {}, tone = SoftTone.Danger)
                TindivoSecondaryButton(text = "Volver a pedir", onClick = {}, enabled = false)
                TindivoSoftButton(text = "Copiar", onClick = {})
                TindivoSoftButton(text = "Vaciar", onClick = {}, tone = SoftTone.Danger, icon = TindivoIcons.Delete)
            }
        }

    @Test
    fun campos() =
        capturar("campos") {
            Pila {
                TindivoField(value = "", onValueChange = {}, label = "Nota para el motorizado · opcional")
                TindivoField(value = "Jr. Lima 214", onValueChange = {}, label = "Dirección")
                TindivoField(
                    value = "",
                    onValueChange = {},
                    label = "Tu nombre",
                    isError = true,
                    supportingText = { Text("Escribe tu nombre") },
                )
                TindivoField(value = "María", onValueChange = {}, label = "Tu nombre", enabled = false)
            }
        }

    @Test
    fun filas() =
        capturar("filas") {
            Pila {
                TindivoSectionTitle("¿Cómo pagas?")
                TindivoCard {
                    TindivoChoiceRow(selected = true, title = "Efectivo", onClick = {})
                    TindivoRowDivider(visible = false)
                    TindivoChoiceRow(selected = false, title = "Yape o Plin", onClick = {})
                    TindivoRowDivider()
                    TindivoChoiceRow(
                        selected = false,
                        title = "Yape o Plin por adelantado",
                        support = "Por ahora no puedes elegir esta opción",
                        enabled = false,
                        onClick = {},
                    )
                }
                TindivoCard {
                    TindivoRow(icon = TindivoIcons.Place, action = "Cambiar", onClick = {}) {
                        TindivoRowTitle("Jr. Lima 214")
                        TindivoRowSupport("Puerta verde, frente a la plaza")
                    }
                }
                TindivoCard {
                    Pila {
                        TindivoItemRow(2, "1/4 de pollo", "S/ 45.00", listOf("Arroz chaufa", "Nota: Sin ají"))
                        TindivoAmountRow("Envío", "Gratis", struckAmount = "S/ 4.00")
                        TindivoAmountRow("Total", "S/ 45.00", total = true)
                    }
                }
            }
        }

    @Test
    fun cabeceraSelectorYAvisos() =
        capturar("cabecera_selector_avisos") {
            Column {
                TindivoTopBar(title = "Mi bolsa", subtitle = "La Florencia", backLabel = "Volver", onBack = {})
                Pila {
                    TindivoSegments(
                        options =
                            listOf(
                                SegmentOption("Delivery", TindivoIcons.LocalShipping),
                                SegmentOption("Recojo", TindivoIcons.Storefront),
                            ),
                        selected = 0,
                        onSelect = {},
                    )
                    NoticeTone.entries.forEach {
                        TindivoNotice(
                            text = "Revisa el total antes de confirmar.",
                            tone = it,
                        )
                    }
                }
                TindivoBottomBar { TindivoPrimaryButton(text = "Continuar", onClick = {}) }
            }
        }

    @Composable
    private fun Pila(content: @Composable () -> Unit) {
        Column(
            modifier = Modifier.padding(TindivoSpacing.screen),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
        ) { content() }
    }
}
