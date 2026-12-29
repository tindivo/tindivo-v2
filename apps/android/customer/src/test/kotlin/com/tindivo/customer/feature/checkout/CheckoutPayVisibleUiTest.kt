package com.tindivo.customer.feature.checkout

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasScrollToKeyAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToKey
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.feature.PayMethod
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.math.BigDecimal

/**
 * Cómo se paga, a la vista (auditoría UX 2026-12-26, puntos 3 y 6; D-50): se propone el método del último pedido si este
 * pedido lo permite, nunca el monto del efectivo, y el método se lee junto al botón antes de enviar. La barra de abajo
 * lleva una sola línea sobre la ubicación y el resto va en la sección de pago; en duda, la explicación va en la barra.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class CheckoutPayVisibleUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private var confirmed = 0

    private val quote =
        QuoteView(
            subtotal = BigDecimal("53.50"),
            deliveryFee = BigDecimal("4.00"),
            nominalDeliveryFee = BigDecimal("4.00"),
            freeDelivery = false,
            freeReason = null,
            far = false,
            total = BigDecimal("57.50"),
            prepayThreshold = BigDecimal("80.00"),
            options = listOf(PayOption(PayMethod.Cash, true, null), PayOption(PayMethod.Yape, true, null)),
            cash = CashRules(BigDecimal("100.00"), BigDecimal("50.00"), BigDecimal("0.50")),
            lineTotals = listOf(BigDecimal("53.50")),
        )

    /** Quien no tiene compra previa: el servidor le ofrece además pagar por adelantado, que es lo que le toca sin ubicación. */
    private val newcomer = quote.copy(options = quote.options + PayOption(PayMethod.Prepaid, true, null))

    private val home =
        AddressUi(
            id = "a",
            label = "Casa",
            line = "Jr. Lima 214",
            reference = "Puerta verde, frente a la plaza",
            lat = BigDecimal("-9.1234567"),
            lng = BigDecimal("-78.1234567"),
            confirmedAt = "2026-11-01T15:00:00Z",
            accuracyM = null,
            isDefault = true,
        )

    /** El checkout tal como queda al llegar la primera cotización, sin que la persona haya tocado nada. */
    private fun justQuoted(
        lastIntent: String?,
        view: QuoteView = quote,
    ) = CheckoutUiState(
        phase = CheckoutPhase.Form,
        businessName = "La Florencia",
        etaMin = 25,
        etaMax = 35,
        addresses = listOf(home),
        selectedAddressId = "a",
        name = "María Quispe",
        phone = "987654321",
        phoneVerified = true,
        lines = listOf(BagLineUi("1/4 de pollo a la brasa", 2, emptyList(), null)),
    ).withQuote(QuoteOutcome.Ok(view), lastIntent)

    private fun show(state: CheckoutUiState) {
        composeRule.setContent {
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
                            onConfirm = { confirmed++ },
                            onOrdersOpened = {},
                            onAcknowledge = {},
                            sheets = CheckoutSheetActions({}, {}, {}, {}, {}, {}, onProfileCompleted = {}),
                        ),
                    sessionSignedIn = { true },
                )
            }
        }
    }

    private fun bounds(text: String) = composeRule.onNodeWithText(text).getBoundsInRoot()

    @Test
    fun `quien vuelve ve como paga sin bajar, en la seccion y junto al boton`() {
        show(justQuoted("pending_yape"))

        // La barra fija tapa la lista: lo que se ve es lo que queda por encima de su botón.
        val button = composeRule.onNodeWithContentDescription("Confirmar pedido", substring = true).getBoundsInRoot()
        assertTrue("Las dos filas quedan sobre la barra", bounds("Yape o Plin").bottom < button.top)
        composeRule.onNodeWithText("Incluye $ENVIO de envío · Yape o Plin al recibir").assertIsDisplayed()
    }

    @Test
    fun `si el ultimo pedido fue en efectivo se propone el metodo, nunca el monto, y no se envia nada`() {
        val state = justQuoted("pending_cash")
        assertEquals(PayMethod.Cash, state.pay)
        assertEquals(CashChoice.None, state.cash)
        show(state)

        composeRule.onNodeWithText("Incluye $ENVIO de envío · Efectivo al recibir").assertIsDisplayed()
        composeRule.onNodeWithText("Revisa con cuánto pagas").performClick()
        composeRule.waitForIdle()

        listOf("Exacto", "Otro", "vuelto $VUELTO").forEach { composeRule.onNodeWithText(it).assertIsNotSelected() }
        assertEquals(0, confirmed)
    }

    @Test
    fun `sin pedido anterior no se propone ninguno y el boton lleva a elegirlo`() {
        val state = justQuoted(null)
        assertEquals(null, state.pay)
        show(state)

        composeRule.onNodeWithText("Elige cómo pagas").performClick()
        composeRule.waitForIdle()
        assertEquals(0, confirmed)
    }

    @Test
    fun `la barra dice una sola linea de ubicacion y el resto va en la seccion de pago`() {
        show(justQuoted("pending_yape", newcomer))
        composeRule.onNode(hasScrollToKeyAction()).performScrollToKey(PAYMENT_ITEM_KEY)
        composeRule.waitForIdle()

        composeRule.onAllNodesWithText(DETALLE).assertCountEquals(1)
        assertTrue("El detalle va en la sección", bounds(DETALLE).top > bounds("¿Cómo pagas?").top)
        assertTrue("y no en la barra", bounds(DETALLE).bottom < bounds(COMPARTE).top)
        composeRule.onNodeWithContentDescription("Confirmar pedido", substring = true).assertIsDisplayed()
    }

    private fun assertNothingAboutLocation() {
        composeRule.onAllNodesWithText(COMPARTE).assertCountEquals(0)
        composeRule.onNode(hasScrollToKeyAction()).performScrollToKey(PAYMENT_ITEM_KEY)
        composeRule.waitForIdle()
        composeRule.onAllNodesWithText(DETALLE).assertCountEquals(0)
    }

    @Test
    fun `quien paga por adelantado no ve nada de ubicacion`() {
        show(justQuoted(null, quote.copy(options = listOf(PayOption(PayMethod.Prepaid, true, null)))))

        assertNothingAboutLocation()
    }

    @Test
    fun `al cliente de confianza, a quien no se le pide, no se le dice nada de ubicacion`() {
        show(justQuoted("pending_yape").copy(previousPurchase = true))

        assertNothingAboutLocation()
    }

    @Test
    fun `al cliente de confianza tampoco se le dice nada mientras se vuelve a cotizar`() {
        show(justQuoted("pending_yape").copy(previousPurchase = true, quoteStatus = QuoteStatus.Loading))

        assertNothingAboutLocation()
    }

    /** Se le va a pedir el permiso y no consta que lo necesite: la explicación se ve junto al botón, sin bajar. */
    private fun assertExplainedBeforeAsking(state: CheckoutUiState) {
        show(state)

        composeRule.onNodeWithText(DETALLE).assertIsDisplayed()
        composeRule.onAllNodesWithText(COMPARTE).assertCountEquals(0)
        val button = composeRule.onNodeWithContentDescription("Confirmar pedido", substring = true)
        assertTrue("Se lee antes del botón", bounds(DETALLE).bottom <= button.getBoundsInRoot().top)

        button.performClick()
        composeRule.waitForIdle()
        assertEquals("El diálogo del sistema está abierto", 0, confirmed)
        composeRule.onAllNodesWithText(DETALLE).assertCountEquals(0)
    }

    @Test
    fun `CA-CHK-16 en duda, sin saber si es de confianza y sin adelantado, se explica antes de pedir`() =
        assertExplainedBeforeAsking(justQuoted("pending_yape"))

    @Test
    fun `CA-CHK-16 en duda, con compra previa y adelantado en la cotizacion, se explica antes de pedir`() =
        assertExplainedBeforeAsking(justQuoted("pending_yape", newcomer).copy(previousPurchase = true))

    @Test
    @Config(qualifiers = "w360dp-h800dp-xhdpi")
    fun `CA-CHK-16 en duda, en un celular angosto tambien se ve sin bajar`() =
        assertExplainedBeforeAsking(justQuoted("pending_yape"))

    @Test
    fun `CA-CHK-16 en duda, la explicacion sale una vez y no parpadea al volver a cotizar`() {
        show(justQuoted("pending_yape").copy(quoteStatus = QuoteStatus.Loading))

        composeRule.onNodeWithText(DETALLE).assertIsDisplayed()
        composeRule.onNode(hasScrollToKeyAction()).performScrollToKey(PAYMENT_ITEM_KEY)
        composeRule.waitForIdle()
        composeRule.onAllNodesWithText(DETALLE).assertCountEquals(1)
    }

    @Test
    fun `mientras no hay cotizacion no se dice nada de ubicacion`() {
        show(justQuoted("pending_yape", newcomer).copy(quote = null, quoteStatus = QuoteStatus.Loading))

        assertNothingAboutLocation()
    }

    @Test
    fun `al volver a cotizar la linea de quien la necesita no parpadea`() {
        show(justQuoted("pending_yape", newcomer).copy(quoteStatus = QuoteStatus.Loading))

        composeRule.onNodeWithText(COMPARTE).assertIsDisplayed()
    }

    @Test
    fun `CA-CHK-19 al cliente de confianza el toque confirma ya, sin dialogo de permiso`() {
        show(justQuoted("pending_yape").copy(previousPurchase = true))

        composeRule.onNodeWithContentDescription("Confirmar pedido", substring = true).performClick()
        composeRule.waitForIdle()

        assertEquals(1, confirmed)
    }

    @Test
    fun `a quien no consta como de confianza se le pide el permiso antes de confirmar`() {
        show(justQuoted("pending_yape", newcomer))

        composeRule.onNodeWithContentDescription("Confirmar pedido", substring = true).performClick()
        composeRule.waitForIdle()

        assertEquals("El diálogo del sistema está abierto", 0, confirmed)
    }

    private companion object {
        /** Con el espacio duro que pone `formatSoles`: el importe nunca se parte en dos líneas. */
        val ENVIO = BigDecimal("4.00").soles()
        val VUELTO = BigDecimal("42.50").soles()
        const val COMPARTE = "Comparte tu ubicación para poder pagar al recibir."
        const val DETALLE =
            "Usamos tu ubicación mientras haces el pedido para saber si puedes pagar al recibir. " +
                "Si no la compartes, igual puedes pedir."
    }
}
