package com.tindivo.customer.feature.cart

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.di.toCartMenu
import com.tindivo.customer.feature.catalog.business.BusinessDetailUi
import com.tindivo.customer.feature.catalog.business.ScheduleDayUi
import com.tindivo.customer.support.UNAVAILABLE_AMOUNT
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.math.BigDecimal
import java.time.Instant

/**
 * El botón de la bolsa nunca es un callejón (auditoría UX 2026-12-26, puntos 1 y 2): con una línea que no se puede pedir
 * dice qué hacer y lleva a ella; con el local cerrado dice cuándo abre y ofrece salir sin perder la bolsa.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w360dp-h640dp-xhdpi")
class BagContinueUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private var checkouts = 0
    private var seeBusinesses = 0
    private var bagTouched = 0

    private fun line(
        n: Int,
        issue: LineIssue?,
    ) = CartLineUi(
        signature = "linea-$n",
        name = "Plato $n",
        options = emptyList(),
        note = null,
        quantity = 1,
        total = if (issue == LineIssue.PriceUnavailable) UNAVAILABLE_AMOUNT else "S/ 10.00",
        canIncrease = true,
        imageUrl = null,
        issue = issue,
    )

    private fun show(state: CartUiState) {
        composeRule.setContent {
            TindivoTheme {
                CartScreen(
                    state = state,
                    actions =
                        CartActions(
                            onBack = {},
                            onAddMore = {},
                            onSeeBusinesses = { seeBusinesses++ },
                            onChangeQuantity = { _, _, _ -> bagTouched++ },
                            onRemove = { _, _ -> bagTouched++ },
                            onClear = { bagTouched++ },
                            onCheckout = { checkouts++ },
                        ),
                )
            }
        }
    }

    private fun showIssues(
        vararg issues: LineIssue?,
        gate: ContinueGate = ContinueGate.InvalidLines,
    ) = show(
        CartUiState.Filled(
            bag = BagRef(viewer = null, fingerprint = "huella"),
            businessId = NEGOCIO,
            businessName = "La Florencia",
            lines = issues.mapIndexed { i, issue -> line(i + 1, issue) },
            subtotal = if (gate == ContinueGate.UnreadableAmount) UNAVAILABLE_AMOUNT else "S/ 60.00",
            gate = gate,
        ),
    )

    private fun button(text: String) = composeRule.onNodeWithContentDescription(text)

    @Test
    fun `con un plato agotado el boton sigue activo, dice que hacer y baja hasta el primero marcado`() {
        showIssues(null, null, null, null, null, null, LineIssue.SoldOut, LineIssue.SoldOut)
        composeRule.onNodeWithText("Plato 7").assertIsNotDisplayed()

        button(QUITA_LO_AGOTADO).assertIsEnabled().assertHeightIsAtLeast(48.dp).performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("Plato 7").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Quitar Plato 7").assertIsDisplayed()
        assertEquals("No se avanza ni se quita nada por la persona", 0, checkouts + bagTouched + seeBusinesses)
    }

    @Test
    fun `desde el final de la bolsa tambien sube hasta el plato agotado`() {
        showIssues(LineIssue.SoldOut, null, null, null, null, null)
        composeRule.onNode(hasScrollToIndexAction()).performScrollToIndex(LAST_ITEM)
        composeRule.onNodeWithText("Plato 1").assertIsNotDisplayed()

        button(QUITA_LO_AGOTADO).performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("Plato 1").assertIsDisplayed()
    }

    @Test
    fun `si la causa no es un agotado, el boton no dice agotado y lleva igual a la linea`() {
        showIssues(null, null, null, null, null, null, LineIssue.PriceChanged)

        composeRule.onAllNodesWithContentDescription(QUITA_LO_AGOTADO).assertCountEquals(0)
        button(REVISA_TU_BOLSA).assertIsEnabled().performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("El precio cambió. Quítalo y vuelve a agregarlo.").assertIsDisplayed()
        assertEquals(0, checkouts)
    }

    @Test
    fun `un agotado y un plato retirado a la vez, el boton no promete que baste quitar lo agotado`() {
        showIssues(LineIssue.SoldOut, LineIssue.Removed)

        composeRule.onAllNodesWithContentDescription(QUITA_LO_AGOTADO).assertCountEquals(0)
        button(REVISA_TU_BOLSA).assertIsEnabled()
    }

    @Test
    fun `con un precio que no se puede mostrar el boton lleva a esa linea y no avanza`() {
        showIssues(null, null, null, null, null, null, LineIssue.PriceUnavailable, gate = ContinueGate.UnreadableAmount)

        button("$REVISA_TU_BOLSA, Precio no disponible").assertIsEnabled().performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("No podemos mostrar el precio por ahora").assertIsDisplayed()
        assertEquals(0, checkouts)
    }

    /** La bolsa de verdad contra la carta de verdad (con su horario), un lunes a mediodía en Lima. */
    private fun showAgainst(
        schedule: List<ScheduleDayUi>,
        openingConfirmed: Boolean? = null,
    ) {
        val dish = CartLine("p1", "Plato 1", BigDecimal("10"), emptyList(), null, 1, null)
        val cart = Cart(NEGOCIO, "La Florencia", listOf(dish))
        val menu =
            BusinessDetailUi(
                id = NEGOCIO,
                name = "La Florencia",
                tagline = null,
                logoUrl = null,
                bannerUrl = null,
                accent = null,
                categories = emptyList(),
                schedule = schedule,
                openingConfirmed = openingConfirmed,
            ).toCartMenu()
        show(cart.toUi(null).checkedAgainst(cart, MenuCheck.Ready(NEGOCIO, menu, MONDAY_NOON), MONDAY_NOON))
    }

    private fun opens(
        day: Int,
        from: String,
    ) = ScheduleDayUi(day, true, from, "23:00", null, null)

    @Test
    fun `cerrado y abre hoy, dice la hora, que la bolsa se queda y ofrece otros restaurantes`() {
        showAgainst(listOf(opens(MONDAY, "19:00")))

        composeRule.onNodeWithText("Cerrado · abre hoy a las 19:00. Tu bolsa se queda guardada.").assertIsDisplayed()
        button(VER_OTROS).assertIsEnabled().assertHeightIsAtLeast(48.dp).performClick()

        assertEquals(1, seeBusinesses)
        assertEquals("Salir no toca la bolsa ni avanza", 0, checkouts + bagTouched)
    }

    @Test
    fun `cerrado y abre mañana`() {
        showAgainst(listOf(opens(MONDAY + 1, "11:30")))
        composeRule
            .onNodeWithText("Cerrado · abre mañana a las 11:30. Tu bolsa se queda guardada.")
            .assertIsDisplayed()
    }

    @Test
    fun `cerrado y abre otro dia, nombra el dia`() {
        showAgainst(listOf(opens(SATURDAY, "11:00")))
        composeRule
            .onNodeWithText("Cerrado · abre el sáb a las 11:00. Tu bolsa se queda guardada.")
            .assertIsDisplayed()
    }

    @Test
    fun `cerrado porque hoy no confirmo que atiende, no inventa una hora`() {
        showAgainst(listOf(opens(MONDAY, "09:00")), openingConfirmed = false)
        composeRule.onNodeWithText(CERRADO_SIN_HORA).assertIsDisplayed()
        button(VER_OTROS).assertIsEnabled()
    }

    @Test
    fun `cerrado sin ninguna apertura en el horario, no inventa una hora`() {
        showAgainst(listOf(ScheduleDayUi(MONDAY, false, null, null, null, null)))
        composeRule.onNodeWithText(CERRADO_SIN_HORA).assertIsDisplayed()
        button(VER_OTROS).assertIsEnabled()
    }

    private companion object {
        const val NEGOCIO = "negocio-1"
        const val QUITA_LO_AGOTADO = "Quita lo agotado para continuar"
        const val REVISA_TU_BOLSA = "Revisa tu bolsa"
        const val VER_OTROS = "Ver otros restaurantes"
        const val CERRADO_SIN_HORA = "Cerrado ahora. Tu bolsa se queda guardada."
        const val MONDAY = 0
        const val SATURDAY = 5

        /** «Vaciar», al final de la lista. */
        const val LAST_ITEM = 2
        val MONDAY_NOON: Instant = Instant.parse("2026-10-26T17:00:00Z")
    }
}
