package com.tindivo.customer.feature.orders

import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.util.UUID

/**
 * C1C-002: el pedido que nació con un total distinto del confirmado (un servidor que ignora `expectedTotal`) se abre
 * igual y lo dice una sola vez, con el total del servidor, sin quitar de la vista cómo pagar.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class TotalChangedNoticeTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val order =
        OrderDetailUi(
            id = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01"),
            shortId = "ABCD2345",
            businessName = "La Florencia",
            phase = OrderPhase.Active(TrackingStep.Received),
            headline = OrderHeadline.Progress(OrderHero.PayNow),
            isPickup = false,
            lines = emptyList(),
            deliveryFee = "S/ 4.00",
            total = "S/ 35.50",
            totalPaid = false,
            cash = null,
            address = "Jr. Lima 214",
            reference = null,
            customerNotes = null,
            driver = null,
            appealViaSupport = false,
            awaitingPrepayment = true,
        )

    private val prepay =
        PrepayUiState(
            info =
                PrepayInfoState.Ready(
                    PrepayDetails(
                        businessName = "La Florencia",
                        payee = PrepayPayee(PayWallet.Yape, "987654321", "Rosa P.", null),
                        lastTry = false,
                        canUpload = true,
                    ),
                ),
            countdown = PrepayCountdown.Remaining(10),
        )

    private fun show(
        order: OrderDetailUi = this.order,
        totalChanged: Boolean = true,
    ) {
        composeRule.setContent {
            TindivoTheme {
                OrderDetailScreen(
                    state = OrderDetailUiState.Loaded(order),
                    onRetry = {},
                    onOpenLink = {},
                    onBack = {},
                    prepay = prepay,
                    totalChanged = totalChanged,
                )
            }
        }
        composeRule.waitForIdle()
    }

    @Test
    fun `dice el total del servidor una sola vez y lo anuncia el lector de pantalla`() {
        show()
        composeRule.onAllNodesWithText(NOTICE).assertCountEquals(1)
        val polite = SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        composeRule.onAllNodes(hasText(NOTICE) and polite).assertCountEquals(1)
    }

    @Test
    fun `con el aviso a la vista se sigue viendo el plazo y como pagar`() {
        show()
        composeRule.onNodeWithText(NOTICE).assertIsDisplayed()
        composeRule.onNodeWithText("Te quedan 10 min").assertIsDisplayed()
        composeRule.onNodeWithText("Paga tu pedido").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("987654321").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `sin cambio de total no hay aviso`() {
        show(totalChanged = false)
        composeRule.onAllNodesWithText("Cambió mientras", substring = true).assertCountEquals(0)
    }

    @Test
    fun `un pedido cancelado o entregado ya no lo dice`() {
        show(order.copy(phase = OrderPhase.Delivered, awaitingPrepayment = false))
        composeRule.onAllNodesWithText("Cambió mientras", substring = true).assertCountEquals(0)
    }

    private companion object {
        const val NOTICE = "El total de tu pedido es S/ 35.50. Cambió mientras lo confirmabas."
    }
}
