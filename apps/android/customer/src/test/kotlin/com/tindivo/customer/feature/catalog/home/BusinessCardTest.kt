package com.tindivo.customer.feature.catalog.home

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/** Un negocio cerrado se ve atenuado en Inicio, pero se abre: su carta dice cuándo abre (CUS-CAT-012). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class BusinessCardTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun card(closed: Boolean) = BusinessCardUi("n", "La Florencia", null, null, null, closed, 25, 35)

    @Test
    fun `un negocio cerrado se ve atenuado y uno abierto no`() {
        assertTrue(cardDimmed(card(closed = true)))
        assertFalse(cardDimmed(card(closed = false)))
    }

    @Test
    fun `tocar la tarjeta de un negocio cerrado abre el negocio`() {
        var opened = 0
        composeRule.setContent {
            TindivoTheme { BusinessCard(business = card(closed = true), whatsapp = false, onClick = { opened++ }) }
        }

        composeRule.onNodeWithText("La Florencia").performClick()

        assertEquals(1, opened)
    }

    @Test
    fun `tocar la tarjeta de un negocio abierto abre el negocio`() {
        var opened = 0
        composeRule.setContent {
            TindivoTheme { BusinessCard(business = card(closed = false), whatsapp = false, onClick = { opened++ }) }
        }

        composeRule.onNodeWithText("La Florencia").performClick()

        assertEquals(1, opened)
    }
}
