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

/** El pedido anterior: si consta que llegó se dice, y si no se sabe también (Jesús, 2026-12-27). Los botones no cambian. */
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
                            onOrderOpened = {},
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
        composeRule.onNodeWithText(AGAIN).assertIsNotEnabled()
        composeRule.onNodeWithText("Ver mis pedidos").performClick()
        assertEquals(listOf("vistos", "pedidos"), calls)
    }

    @Test
    fun `despues de ver Mis pedidos puede hacer este`() {
        show(arrived = true, seen = true)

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
    }
}
