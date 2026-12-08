package com.tindivo.customer.feature.catalog.home

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/** CA6.1 y CA6.2: el banner de comida del Inicio y su acción. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class FoodBannerTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun business(n: Int) = BusinessCardUi("id$n", "Negocio $n", "Comida", null, null, false, 25, 35)

    private fun show(count: Int) {
        composeRule.setContent {
            TindivoTheme {
                CatalogHomeScreen(
                    state = CatalogHomeUiState.Loaded(restaurants = (1..count).map(::business), whatsapp = emptyList()),
                    onRefresh = {},
                    onOpenBusiness = {},
                    courierInLaunch = false,
                )
            }
        }
    }

    @Test
    fun `CA6_1 con Entregas apagada el banner tiene sus tres textos en un solo nodo con clic`() {
        show(count = 3)

        composeRule.onNodeWithText("Tu comida, a tu puerta").assertIsDisplayed()
        composeRule.onNodeWithText("Elige, pide y sigue tu pedido desde aquí").assertIsDisplayed()
        composeRule.onNodeWithText("Ver restaurantes").assertIsDisplayed()
        val banner =
            hasClickAction() and
                hasText("Tu comida, a tu puerta") and
                hasText("Elige, pide y sigue tu pedido desde aquí") and
                hasText("Ver restaurantes")
        val clickableWithTexts = composeRule.onAllNodes(banner).fetchSemanticsNodes()
        // Un solo nodo junta los tres textos y es el que responde al clic.
        assertEquals(1, clickableWithTexts.size)
    }

    @Test
    fun `CA6_2 tocar el banner con muchos restaurantes baja hasta el encabezado Restaurantes`() {
        show(count = 12)
        composeRule.onNodeWithText("¿Qué pedimos hoy?").assertIsDisplayed()

        composeRule.onNodeWithText("Ver restaurantes").performClick()
        composeRule.waitForIdle()

        // El título y el banner quedaron arriba, fuera de la vista; el encabezado es lo primero que se ve.
        composeRule.onNodeWithText("¿Qué pedimos hoy?").assertDoesNotExist()
        composeRule.onNodeWithText("Restaurantes").assertIsDisplayed()
    }
}
