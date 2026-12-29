package com.tindivo.customer.feature

import androidx.compose.runtime.Composable
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performSemanticsAction
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.feature.catalog.business.CartBar
import com.tindivo.customer.feature.catalog.business.CartBarUi
import com.tindivo.customer.feature.catalog.home.HomeChip
import com.tindivo.customer.feature.catalog.home.HomeTopBar
import com.tindivo.customer.feature.store.StoreCardUi
import com.tindivo.customer.feature.store.StoreProductCard
import com.tindivo.customer.feature.store.StoreStatusUi
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import java.util.UUID

/**
 * Lo que se lee de una vez con `clearAndSetSemantics` también se puede activar: con la acción de accesibilidad, no con
 * un toque simulado, que pasaría aunque faltara.
 */
@RunWith(RobolectricTestRunner::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
class TalkBackClickTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun activates(
        description: String,
        content: @Composable (onClick: () -> Unit) -> Unit,
    ) {
        var taps = 0
        composeRule.setContent { TindivoTheme { content { taps++ } } }
        composeRule
            .onNodeWithContentDescription(description, substring = true)
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
            .performSemanticsAction(SemanticsActions.OnClick)
        composeRule.runOnIdle { assertEquals(1, taps) }
    }

    @Test
    fun `la barra de la bolsa se activa con TalkBack`() =
        activates("Ver mi bolsa") { onClick -> CartBar(CartBarUi(count = 2, subtotal = "S/ 45.00"), onClick) }

    @Test
    fun `la direccion del inicio se activa con TalkBack`() =
        activates("Elige tu dirección de entrega") { onClick ->
            HomeTopBar(bagCount = 0, onOpenBag = {}, chip = HomeChip.Pick, onOpenAddress = onClick)
        }

    @Test
    fun `una pieza de la tienda se activa con TalkBack`() =
        activates("Casaca de jean") { onClick -> StoreProductCard(card = piece, onClick = onClick) }

    private val piece =
        StoreCardUi(
            id = UUID(0, 1),
            slug = "casaca-de-jean",
            title = "Casaca de jean",
            priceText = "S/ 19.90",
            previousPriceText = null,
            sizeLabel = null,
            status = StoreStatusUi.Available,
            badge = null,
            thumbUrl = null,
            focusX = 0.5f,
            focusY = 0.5f,
        )
}
