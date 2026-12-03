package com.tindivo.core.designsystem

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode

@RunWith(RobolectricTestRunner::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
class ScreenStatesTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `LoadingState muestra su etiqueta`() {
        composeRule.setContent { TindivoTheme { LoadingState(label = "Cargando tus pedidos") } }
        composeRule.onNodeWithText("Cargando tus pedidos").assertIsDisplayed()
    }

    @Test
    fun `EmptyState con accion la dispara al tocar el boton`() {
        var toques = 0
        composeRule.setContent {
            TindivoTheme {
                EmptyState(
                    title = "Sin pedidos",
                    body = "Nada aun",
                    actionLabel = "Ver negocios",
                    onAction = { toques++ },
                )
            }
        }
        composeRule.onNodeWithText("Ver negocios").performClick()
        assertEquals(1, toques)
    }

    @Test
    fun `EmptyState sin onAction no ofrece boton`() {
        composeRule.setContent {
            TindivoTheme { EmptyState(title = "Sin pedidos", body = "Nada aun", actionLabel = "Ver negocios") }
        }
        composeRule.onNodeWithText("Sin pedidos").assertIsDisplayed()
        composeRule.onAllNodesWithText("Ver negocios").assertCountEquals(0)
    }

    @Test
    fun `EmptyState sin etiqueta no ofrece boton`() {
        composeRule.setContent {
            TindivoTheme { EmptyState(title = "Sin pedidos", body = "Nada aun", onAction = {}) }
        }
        composeRule.onNodeWithText("Sin pedidos").assertIsDisplayed()
        composeRule.onAllNodesWithText("Ver negocios").assertCountEquals(0)
    }

    @Test
    fun `ErrorState reintenta al tocar su boton`() {
        var reintentos = 0
        composeRule.setContent {
            TindivoTheme {
                ErrorState(
                    title = "Fallo",
                    body = "Revisa tu conexion",
                    retryLabel = "Reintentar",
                    onRetry = { reintentos++ },
                )
            }
        }
        composeRule.onNodeWithText("Reintentar").assertIsEnabled().performClick()
        assertEquals(1, reintentos)
    }

    @Test
    fun `el titulo de un estado es encabezado para TalkBack`() {
        composeRule.setContent { TindivoTheme { ErrorState("Fallo", "Detalle", "Reintentar", onRetry = {}) } }
        val config = composeRule.onNodeWithText("Fallo").fetchSemanticsNode().config
        assertTrue(config.contains(SemanticsProperties.Heading))
    }
}
