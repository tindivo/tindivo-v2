package com.tindivo.customer.feature.checkout

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.feature.PayMethod
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.math.BigDecimal

/** A 360 dp con la letra del sistema grande, el selector de entrega y el botón se leen enteros y a su tamaño. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w360dp-h800dp-xhdpi")
class CheckoutLargeTextUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val total = BigDecimal("157.50")

    private val quote =
        QuoteView(
            subtotal = BigDecimal("153.50"),
            deliveryFee = BigDecimal("4.00"),
            nominalDeliveryFee = BigDecimal("4.00"),
            freeDelivery = false,
            freeReason = null,
            far = false,
            total = total,
            prepayThreshold = BigDecimal("180.00"),
            options = listOf(PayOption(PayMethod.Cash, true, null), PayOption(PayMethod.Yape, true, null)),
            cash = CashRules(BigDecimal("100.00"), BigDecimal("50.00"), BigDecimal("0.50")),
            lineTotals = listOf(BigDecimal("153.50")),
        )

    private val home =
        AddressUi(
            id = "a",
            label = "Casa",
            line = "Jr. Lima 214",
            reference = "Puerta verde",
            lat = BigDecimal("-9.1234567"),
            lng = BigDecimal("-78.1234567"),
            confirmedAt = "2026-11-01T15:00:00Z",
            accuracyM = null,
            isDefault = true,
        )

    private val state =
        CheckoutUiState(
            phase = CheckoutPhase.Form,
            businessName = "La Florencia",
            acceptsDelivery = true,
            acceptsPickup = true,
            addresses = listOf(home),
            selectedAddressId = "a",
            name = "María Quispe",
            phone = "987654321",
            phoneVerified = true,
            lines = listOf(BagLineUi("1/4 de pollo a la brasa", 2, emptyList(), null)),
        ).withQuote(QuoteOutcome.Ok(quote), "pending_yape")

    private fun show(fontScale: Float) {
        composeRule.setContent {
            val density = LocalDensity.current.density
            CompositionLocalProvider(LocalDensity provides Density(density, fontScale)) {
                TindivoTheme {
                    CheckoutScreen(
                        state = state,
                        actions =
                            CheckoutActions(
                                onBack = {},
                                onOrderOpened = { _, _ -> },
                                onOpenOrders = {},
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
                                onOrdersOpened = {},
                                onAcknowledge = {},
                                sheets = CheckoutSheetActions({}, {}, {}, {}, {}, {}, onProfileCompleted = {}),
                            ),
                        sessionSignedIn = { true },
                    )
                }
            }
        }
    }

    private fun text(value: String) = composeRule.onNodeWithText(value, useUnmergedTree = true)

    private fun SemanticsNodeInteraction.layout(): TextLayoutResult {
        val results = mutableListOf<TextLayoutResult>()
        checkNotNull(fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action).invoke(results)
        return results.single()
    }

    /** Cada línea acaba dentro del ancho que se le dio y no lleva puntos suspensivos. */
    private fun TextLayoutResult.assertNothingCut(text: String) {
        repeat(lineCount) { line ->
            assertFalse(text, isLineEllipsized(line))
            assertTrue("$text: ${getLineRight(line)} en ${size.width}", getLineRight(line) <= size.width)
        }
    }

    @Test
    fun `Delivery y Recojo salen en una sola linea con letra grande`() {
        show(LARGE)

        listOf("Delivery", "Recojo").forEach {
            assertEquals(it, 1, text(it).layout().lineCount)
            text(it).layout().assertNothingCut(it)
        }
    }

    @Test
    fun `Delivery no se parte ni con la letra al doble`() {
        show(DOUBLE)

        assertEquals(1, text("Delivery").layout().lineCount)
    }

    @Test
    fun `Confirmar pedido y el total caben dentro del boton con aire`() {
        show(LARGE)

        val button = hasContentDescription("Confirmar pedido", substring = true)
        val pill = composeRule.onNode(button).getBoundsInRoot()
        listOf("Confirmar pedido", total.soles()).forEach {
            val node = composeRule.onNode(hasText(it) and hasAnyAncestor(button), useUnmergedTree = true)
            val bounds = node.getBoundsInRoot()
            assertTrue("$it: aire arriba (${bounds.top - pill.top})", bounds.top - pill.top >= AIR)
            assertTrue("$it: aire abajo (${pill.bottom - bounds.bottom})", pill.bottom - bounds.bottom >= AIR)
            node.layout().assertNothingCut(it)
        }
    }

    private companion object {
        val AIR = 8.dp
        const val LARGE = 1.3f
        const val DOUBLE = 2f
    }
}
