package com.tindivo.customer.feature.checkout

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithText
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.math.BigDecimal

/**
 * «¿Con cuánto pagas?»: el billete elegido se ve elegido como el resto del checkout (borde naranja y visto) y TalkBack
 * lo anuncia como seleccionado. Solo uno lleva el visto.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class CashSelectorSelectionTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val rules = CashRules(BigDecimal("100.00"), BigDecimal("50.00"), BigDecimal("0.50"))
    private val cien = BigDecimal("100.00")

    private fun show(choice: CashChoice) {
        composeRule.setContent {
            TindivoTheme { CashSelector(total = BigDecimal("57.50"), rules = rules, choice = choice, onChoice = {}) }
        }
    }

    @Test
    fun `el billete elegido se anuncia elegido y lleva el visto`() {
        show(CashChoice.Bill(cien))

        composeRule.onNodeWithText(cien.soles()).assertIsSelected()
        composeRule.onNodeWithText("Exacto").assertIsNotSelected()
        composeRule.onAllNodesWithTag(CASH_CHIP_CHECK_TAG, useUnmergedTree = true).assertCountEquals(1)
        composeRule
            .onAllNodes(
                hasTestTag(CASH_CHIP_CHECK_TAG) and hasAnyAncestor(isSelected()),
                useUnmergedTree = true,
            ).assertCountEquals(1)
    }

    @Test
    fun `sin billete elegido no hay visto`() {
        show(CashChoice.None)

        composeRule.onAllNodesWithTag(CASH_CHIP_CHECK_TAG, useUnmergedTree = true).assertCountEquals(0)
    }
}
