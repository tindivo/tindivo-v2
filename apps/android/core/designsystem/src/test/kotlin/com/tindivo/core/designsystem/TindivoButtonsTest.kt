package com.tindivo.core.designsystem

import androidx.compose.ui.test.assertIsEnabled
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
class TindivoButtonsTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `el boton principal habilitado responde al toque`() {
        var toques = 0
        composeRule.setContent { TindivoTheme { TindivoPrimaryButton(text = "Confirmar", onClick = { toques++ }) } }
        composeRule.onNodeWithText("Confirmar").assertIsEnabled().performClick()
        assertEquals(1, toques)
    }

    @Test
    fun `el boton principal deshabilitado no responde`() {
        var toques = 0
        composeRule.setContent {
            TindivoTheme { TindivoPrimaryButton(text = "Confirmar", onClick = { toques++ }, enabled = false) }
        }
        composeRule.onNodeWithText("Confirmar").assertIsNotEnabled().performClick()
        assertEquals(0, toques)
    }

    @Test
    fun `el boton principal cargando no repite la accion`() {
        var toques = 0
        composeRule.setContent {
            TindivoTheme { TindivoPrimaryButton(text = "Confirmar", onClick = { toques++ }, loading = true) }
        }
        composeRule.onNodeWithText("Confirmar").assertIsNotEnabled().performClick()
        assertEquals(0, toques)
    }

    @Test
    fun `el boton secundario habilitado responde al toque`() {
        var toques = 0
        composeRule.setContent { TindivoTheme { TindivoSecondaryButton(text = "Cancelar", onClick = { toques++ }) } }
        composeRule.onNodeWithText("Cancelar").assertIsEnabled().performClick()
        assertEquals(1, toques)
    }

    @Test
    fun `el boton secundario deshabilitado no responde`() {
        var toques = 0
        composeRule.setContent {
            TindivoTheme { TindivoSecondaryButton(text = "Cancelar", onClick = { toques++ }, enabled = false) }
        }
        composeRule.onNodeWithText("Cancelar").assertIsNotEnabled().performClick()
        assertEquals(0, toques)
    }

    @Test
    fun `el boton de texto habilitado responde al toque`() {
        var toques = 0
        composeRule.setContent { TindivoTheme { TindivoTextButton(text = "Ver todo", onClick = { toques++ }) } }
        composeRule.onNodeWithText("Ver todo").assertIsEnabled().performClick()
        assertEquals(1, toques)
    }

    @Test
    fun `el boton de texto deshabilitado no responde`() {
        var toques = 0
        composeRule.setContent {
            TindivoTheme { TindivoTextButton(text = "Ver todo", onClick = { toques++ }, enabled = false) }
        }
        composeRule.onNodeWithText("Ver todo").assertIsNotEnabled().performClick()
        assertEquals(0, toques)
    }
}
