package com.tindivo.customer.feature.catalog.business

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/** CA5.4 y CA5.7: la portada sin foto sin letra suelta y la píldora que dice cuándo abre. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class ClosedPillTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val business =
        BusinessDetailUi(
            id = "negocio",
            name = "Pollería Don Lucho",
            tagline = null,
            logoUrl = null,
            bannerUrl = null,
            accent = null,
            categories = emptyList(),
        )

    private fun show(mode: OrderingMode.Closed?) {
        composeRule.setContent {
            TindivoTheme { BusinessHeader(business = business, closed = true, closedMode = mode) }
        }
    }

    @Test
    fun `CA5_7 cerrado con apertura hoy a las 18 la pildora lo dice`() {
        show(OrderingMode.Closed(OpenStatus.Closed("18:00", 0), "mar"))

        composeRule.onNodeWithText("Cerrado · abre hoy a las 18:00").assertIsDisplayed()
    }

    @Test
    fun `CA5_7 mañana y otro dia tambien`() {
        show(OrderingMode.Closed(OpenStatus.Closed("18:00", 1), "mié"))
        composeRule.onNodeWithText("Cerrado · abre mañana a las 18:00").assertIsDisplayed()
    }

    @Test
    fun `CA5_7 otro dia nombra el dia`() {
        show(OrderingMode.Closed(OpenStatus.Closed("11:00", 3), "sáb"))
        composeRule.onNodeWithText("Cerrado · abre el sáb a las 11:00").assertIsDisplayed()
    }

    @Test
    fun `CA5_7 sin horario futuro o sin confirmar la pildora dice Cerrado ahora`() {
        show(OrderingMode.Closed(OpenStatus.Closed(null, 0), null))
        composeRule.onNodeWithText("Cerrado ahora").assertIsDisplayed()
    }

    @Test
    fun `CA5_6 sin confirmar la barra de abajo dice hasta que hora suele atender`() {
        composeRule.setContent {
            TindivoTheme {
                ClosedBar(
                    OrderingMode.Closed(OpenStatus.Closed(null, 0, notConfirmed = true, usualClose = "22:00"), null),
                )
            }
        }
        composeRule
            .onNodeWithText("Hoy todavía no abre. Suele atender hasta las 22:00: vuelve a mirar en un rato.")
            .assertIsDisplayed()
    }

    @Test
    fun `CA5_6 sin hora conocida la barra usa el texto sin hora`() {
        composeRule.setContent {
            TindivoTheme { ClosedBar(OrderingMode.Closed(OpenStatus.Closed(null, 0, notConfirmed = true), null)) }
        }
        composeRule.onNodeWithText("Hoy todavía no abre. Vuelve a mirar en un rato.").assertIsDisplayed()
    }

    @Test
    fun `CA5_4 la portada sin foto conserva su marca y no tiene ningun texto`() {
        composeRule.setContent { TindivoTheme { BusinessBanner(url = null, name = "Pollería Don Lucho") } }

        composeRule.onNodeWithTag(BANNER_PLACEHOLDER_TAG).assertIsDisplayed()
        val texts =
            composeRule
                .onAllNodes(hasText("", substring = true))
                .fetchSemanticsNodes()
        assertEquals(0, texts.size)
    }
}
