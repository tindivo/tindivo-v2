package com.tindivo.customer.feature.orders

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextLayoutResult
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.support.LETRA_GRANDE
import com.tindivo.customer.support.QUALIFIERS_ANGOSTO
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/** El detalle a 360 dp con letra 1,3: ninguna palabra se parte, y cómo se paga se dice una sola vez. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = QUALIFIERS_ANGOSTO)
class OrderNarrowLargeTextTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun show(order: OrderDetailUi) {
        RuntimeEnvironment.setFontScale(LETRA_GRANDE)
        composeRule.setContent {
            TindivoTheme {
                OrderDetailScreen(
                    state = OrderDetailUiState.Loaded(order),
                    onRetry = {},
                    onOpenLink = {},
                    onBack = {},
                    nanoClock = { ANCLA },
                )
            }
        }
        composeRule.waitForIdle()
    }

    private fun order(status: String) = checkNotNull(detail(status = status).toDetailUi())

    private fun waiting(minutes: Int) =
        order("pending_acceptance").copy(
            currentWait = CurrentWait(WaitKind.Acceptance, minutes, minutes * 60L, ANCLA),
        )

    private fun SemanticsNodeInteraction.lines(): Int {
        val results = mutableListOf<TextLayoutResult>()
        fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action?.invoke(results)
        return results.single().lineCount
    }

    @Test
    fun `los nombres de las etapas no se parten dentro de una palabra`() {
        show(waiting(8))
        for (label in listOf("Recibido", "Preparando", "Entregado")) {
            assertEquals(label, 1, composeRule.onNodeWithText(label, useUnmergedTree = true).lines())
        }
    }

    @Test
    fun `lo que queda y de cuanto no se parten, quepan juntos o no`() {
        show(waiting(15))
        assertEquals(1, composeRule.onNodeWithText("Quedan 15:00").lines())
        assertEquals(1, composeRule.onNodeWithText("de 15 min").lines())
    }

    @Test
    fun `esperando al local el metodo sale una vez, con cuanto paga y su vuelto`() {
        val order = waiting(8)
        assertEquals(PayMethod.Cash, order.payMethod)
        show(order)
        composeRule.onAllNodesWithText("Efectivo", useUnmergedTree = true).assertCountEquals(1)
        composeRule.onAllNodesWithText("Pagas con", substring = true, useUnmergedTree = true).assertCountEquals(1)
        composeRule.onAllNodesWithText("vuelto", substring = true, useUnmergedTree = true).assertCountEquals(1)
    }

    @Test
    fun `cuando el local acepta el metodo sigue una vez, en el resumen, con el subtotal del servidor`() {
        show(order("preparing"))
        composeRule.onAllNodesWithText("Efectivo", useUnmergedTree = true).assertCountEquals(1)
        composeRule.onAllNodesWithText("Pagas con", substring = true, useUnmergedTree = true).assertCountEquals(1)
        composeRule.onAllNodesWithText("Subtotal", useUnmergedTree = true).assertCountEquals(1)
    }
}
