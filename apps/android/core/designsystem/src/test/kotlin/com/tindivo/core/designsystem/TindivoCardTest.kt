package com.tindivo.core.designsystem

import androidx.compose.material3.Text
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode

@RunWith(RobolectricTestRunner::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
class TindivoCardTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `la tarjeta simple muestra su contenido`() {
        composeRule.setContent { TindivoTheme { TindivoCard { Text("Pollería") } } }
        composeRule.onNodeWithText("Pollería").assertIsDisplayed()
    }

    @Test
    fun `la tarjeta tocable dispara su accion`() {
        var toques = 0
        composeRule.setContent { TindivoTheme { TindivoCard(onClick = { toques++ }) { Text("Ver pedido") } } }
        composeRule.onNodeWithText("Ver pedido").assertHasClickAction().performClick()
        assertEquals(1, toques)
    }

    @Test
    fun `la tarjeta tocable deshabilitada no dispara su accion`() {
        var toques = 0
        composeRule.setContent {
            TindivoTheme { TindivoCard(onClick = { toques++ }, enabled = false) { Text("Cerrado") } }
        }
        composeRule.onNodeWithText("Cerrado").assertIsNotEnabled().performClick()
        assertEquals(0, toques)
    }
}
