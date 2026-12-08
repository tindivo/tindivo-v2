package com.tindivo.customer.feature.catalog.home

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/** CA1.4: con Entregas fuera del lanzamiento el Inicio no ofrece pedir una entrega y avisa que viene pronto. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class HomeCourierHiddenTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val state =
        CatalogHomeUiState.Loaded(
            restaurants = listOf(BusinessCardUi("1", "La Florencia", null, null, null, false, 25, 35)),
            whatsapp = emptyList(),
        )

    @Test
    fun `con Entregas apagada no hay tarjeta de entrega y si Proximamente`() {
        composeRule.setContent {
            TindivoTheme {
                CatalogHomeScreen(
                    state = state,
                    onRefresh = {},
                    onOpenBusiness = {},
                    courierInLaunch = false,
                )
            }
        }

        composeRule.onNodeWithText("Pedir una entrega").assertDoesNotExist()
        composeRule.onNodeWithText("Próximamente").assertIsDisplayed()
    }

    @Test
    fun `con Entregas encendida vuelve la tarjeta y se va Proximamente`() {
        composeRule.setContent {
            TindivoTheme {
                CatalogHomeScreen(
                    state = state,
                    onRefresh = {},
                    onOpenBusiness = {},
                    courierInLaunch = true,
                )
            }
        }

        composeRule.onNodeWithText("Pedir una entrega").assertIsDisplayed()
        composeRule.onNodeWithText("Próximamente").assertDoesNotExist()
    }
}
