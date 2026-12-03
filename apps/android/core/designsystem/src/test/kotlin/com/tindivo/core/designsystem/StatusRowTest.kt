package com.tindivo.core.designsystem

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode

@RunWith(RobolectricTestRunner::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
class StatusRowTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `la fila muestra la etiqueta y el valor`() {
        composeRule.setContent { TindivoTheme { StatusRow(label = "Servicio", value = "tindivo-api") } }
        composeRule.onNodeWithText("Servicio").assertIsDisplayed()
        composeRule.onNodeWithText("tindivo-api").assertIsDisplayed()
    }
}
