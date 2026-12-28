package com.tindivo.customer.feature.checkout

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode

/**
 * El pedido anterior (Jesús, 2026-12-27): si consta que llegó se dice, y hacer otro se puede desde el principio; si no se
 * sabe también se dice, y hay que abrir «Mis pedidos» antes.
 */
@RunWith(RobolectricTestRunner::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w360dp-h800dp-xhdpi")
class CheckoutReconcileUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val calls = mutableListOf<String>()

    private fun show(
        arrived: Boolean,
        seen: Boolean = false,
    ) {
        val state =
            CheckoutUiState(phase = CheckoutPhase.Reconcile, earlierOrderArrived = arrived, reconcileSeen = seen)
        composeRule.setContent {
            TindivoTheme {
                CheckoutScreen(
                    state = state,
                    actions =
                        CheckoutActions(
                            onBack = {},
                            onOrderOpened = { _, _ -> },
                            onOpenOrders = { calls += "pedidos" },
                            onSignIn = {},
                            onSeeBusinesses = {},
                        ),
                    form =
                        CheckoutFormActions(
                            onSetMethod = {},
                            onSelectAddress = {},
                            onName = {},
                            onNote = {},
                            onSelectPay = {},
                            onSelectCash = {},
                            onRetryQuote = {},
                            onRetryLoad = {},
                            onConfirm = {},
                            onOrdersOpened = { calls += "vistos" },
                            onAcknowledge = { calls += "otro" },
                            sheets = CheckoutSheetActions({}, {}, {}, {}, {}, {}, onProfileCompleted = {}),
                        ),
                    sessionSignedIn = { true },
                )
            }
        }
    }

    @Test
    fun `si consta que el pedido anterior llego, lo dice y pregunta si quiere otro`() {
        show(arrived = true)

        composeRule.onNodeWithText(ARRIVED).assertIsDisplayed()
        composeRule.onAllNodesWithText(UNKNOWN).assertCountEquals(0)
        composeRule.onAllNodesWithText("Se cortó la conexión", substring = true).assertCountEquals(0)
        composeRule.onNodeWithText(AGAIN).assertIsEnabled()
        composeRule.onNodeWithText("Ver mis pedidos").performClick()
        assertEquals(listOf("vistos", "pedidos"), calls)
    }

    @Test
    fun `si consta que llego, el segundo toque de un doble toque en Confirmar no hace otro pedido`() {
        composeRule.mainClock.autoAdvance = false
        show(arrived = true)
        composeRule.mainClock.advanceTimeByFrame()

        composeRule.onNodeWithText(AGAIN).assertIsEnabled().performClick()
        composeRule.mainClock.advanceTimeBy(SLOW_DOUBLE_TAP_MS)
        composeRule.onNodeWithText(AGAIN).performClick()
        composeRule.mainClock.advanceTimeByFrame()
        assertEquals(emptyList<String>(), calls)

        composeRule.mainClock.advanceTimeBy(ONE_SECOND_MS)
        composeRule.onNodeWithText(AGAIN).performClick()
        composeRule.mainClock.advanceTimeByFrame()
        assertEquals(listOf("otro"), calls)
    }

    @Test
    fun `si no se sabe, despues de ver Mis pedidos puede hacer este al primer toque`() {
        show(arrived = false, seen = true)

        composeRule.onNodeWithText(AGAIN).assertIsEnabled().performClick()
        assertEquals(listOf("otro"), calls)
    }

    @Test
    fun `si no se sabe, sigue diciendo que no se sabe`() {
        show(arrived = false)

        composeRule.onNodeWithText(UNKNOWN).assertIsDisplayed()
        composeRule.onAllNodesWithText(ARRIVED).assertCountEquals(0)
        composeRule.onNodeWithText("Ver mis pedidos").assertIsDisplayed()
        composeRule.onNodeWithText(AGAIN).assertIsNotEnabled()
    }

    private companion object {
        const val ARRIVED = "Tu pedido anterior sí llegó al restaurante. ¿Quieres hacer otro?"
        const val UNKNOWN = "No sabemos si tu pedido anterior llegó"
        const val AGAIN = "Ya revisé, hacer este pedido"
        const val SLOW_DOUBLE_TAP_MS = 400L
        const val ONE_SECOND_MS = 1_000L
    }
}
