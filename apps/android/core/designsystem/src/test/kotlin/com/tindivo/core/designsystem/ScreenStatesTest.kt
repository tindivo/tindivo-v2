package com.tindivo.core.designsystem

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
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
        composeRule.onAllNodes(hasClickAction()).assertCountEquals(0)
    }

    @Test
    fun `EmptyState sin etiqueta no ofrece boton`() {
        composeRule.setContent {
            TindivoTheme { EmptyState(title = "Sin pedidos", body = "Nada aun", onAction = {}) }
        }
        composeRule.onNodeWithText("Sin pedidos").assertIsDisplayed()
        composeRule.onAllNodes(hasClickAction()).assertCountEquals(0)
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

    @Test
    fun `ErrorState sin cuerpo con codigo es un solo nodo de texto y el boton sigue activo`() {
        var reintentos = 0
        composeRule.setContent {
            TindivoTheme {
                ErrorState(
                    title = "Sin conexion",
                    retryLabel = "Reintentar",
                    onRetry = { reintentos++ },
                    detail = "Codigo: x",
                )
            }
        }
        composeRule.onNodeWithText("Sin conexion", substring = true).assertIsDisplayed()
        val textos = composeRule.onNodeWithText("Sin conexion", substring = true).fetchSemanticsNode().config
        val leido = textos[SemanticsProperties.Text].joinToString(" ") { it.text }
        assertEquals("Sin conexion Codigo: x", leido)
        assertTrue(textos.contains(SemanticsProperties.Heading))
        composeRule.onNodeWithText("Reintentar").assertIsEnabled().performClick()
        assertEquals(1, reintentos)
    }

    @Test
    fun `ErrorState sin cuerpo ni codigo solo pinta el titulo y el boton`() {
        composeRule.setContent { TindivoTheme { ErrorState(title = "Fallo", retryLabel = "Reintentar", onRetry = {}) } }
        composeRule.onNodeWithText("Fallo").assertIsDisplayed()
        composeRule.onAllNodes(hasClickAction()).assertCountEquals(1)
        // Sin cuerpo no hay texto vacío: solo el título y la etiqueta del botón.
        val textos = composeRule.onAllNodes(hasText("", substring = true), useUnmergedTree = true).fetchSemanticsNodes()
        val leidos = textos.flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }.map { it.text }
        assertEquals(listOf("Fallo", "Reintentar"), leidos)
    }

    @Test
    fun `ErrorState con cuerpo y sin codigo deja titulo y cuerpo como dos nodos`() {
        composeRule.setContent {
            TindivoTheme { ErrorState(title = "Fallo", body = "Detalle", retryLabel = "Reintentar", onRetry = {}) }
        }
        val textos = composeRule.onAllNodes(hasText("", substring = true), useUnmergedTree = true).fetchSemanticsNodes()
        val leidos = textos.flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }.map { it.text }
        assertEquals(listOf("Fallo", "Detalle", "Reintentar"), leidos)
        composeRule.onNodeWithText("Fallo").assertIsDisplayed()
        composeRule.onNodeWithText("Detalle").assertIsDisplayed()
    }
}
