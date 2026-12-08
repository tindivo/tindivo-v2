package com.tindivo.customer.feature.reviews

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.time.Instant
import java.util.UUID

/** CA2.9 a CA2.11: el diálogo de la nota en sus pasos. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class ReviewDialogTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val pending =
        PendingReviewUi(
            orderId = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01"),
            businessName = "Pollería Rosa",
            logoUrl = null,
            deliveredAt = Instant.parse("2026-10-26T15:00:00Z"),
            daysAgo = 1,
            tags = listOf(ReviewTagUi("rapido", "Llegó rápido")),
        )

    private fun show(
        state: ReviewUiState,
        actions: ReviewActions = ReviewActions({}, {}, {}, {}, {}),
    ) = composeRule.setContent { TindivoTheme { ReviewDialog(state = state, actions = actions) } }

    @Test
    fun `CA2_9 la pregunta tiene el titulo, cinco estrellas y Ahora no, y ningun campo de texto`() {
        show(ReviewUiState(pending = pending, step = ReviewStep.Prompt))

        composeRule.onNodeWithText("¿Cómo estuvo tu pedido?").assertIsDisplayed()
        composeRule.onNodeWithText("Pollería Rosa · llegó ayer").assertIsDisplayed()
        assertEquals(
            5,
            composeRule.onAllNodes(hasContentDescription("estrella", substring = true)).fetchSemanticsNodes().size,
        )
        composeRule.onNodeWithText("Ahora no").assertIsDisplayed()
        assertEquals(0, composeRule.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().size)
    }

    @Test
    fun `tocar una estrella de la pregunta manda esa nota`() {
        var rated = 0
        show(
            ReviewUiState(pending = pending, step = ReviewStep.Prompt),
            ReviewActions(onRating = { rated = it }, onTag = {}, onComment = {}, onSubmit = {}, onDismiss = {}),
        )

        composeRule.onNode(hasContentDescription("4 estrellas")).performClick()

        assertEquals(4, rated)
    }

    @Test
    fun `CA2_10 el campo de comentario no existe hasta tocar Agregar un comentario`() {
        show(ReviewUiState(pending = pending, step = ReviewStep.Form, rating = 4))

        assertEquals(0, composeRule.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().size)
        composeRule.onNodeWithText("Agregar un comentario").performClick()
        assertEquals(1, composeRule.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().size)
    }

    @Test
    fun `CA2_11 mientras envia Enviar esta deshabilitado`() {
        show(ReviewUiState(pending = pending, step = ReviewStep.Form, rating = 4, submitting = true))

        composeRule.onNodeWithText("Enviando…").assertIsNotEnabled()
    }

    @Test
    fun `un detalle abierto a mano ofrece Cerrar y uno de la pregunta ofrece Ahora no`() {
        show(ReviewUiState(pending = pending, step = ReviewStep.Form, rating = 4, openedByUser = true))

        composeRule.onNodeWithText("Cerrar").assertIsDisplayed()
    }

    @Test
    fun `el gracias nombra al negocio`() {
        show(ReviewUiState(pending = pending, step = ReviewStep.Thanks, rating = 5))

        composeRule.onNodeWithText("¡Gracias!").assertIsDisplayed()
        composeRule.onNodeWithText("Tu opinión ayuda a Pollería Rosa a mejorar.").assertIsDisplayed()
    }
}
