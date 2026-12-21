package com.tindivo.customer.feature.courier

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * C2-001: el seguimiento de una entrega entregada o cancelada ofrece «Pedir otra entrega» / «Volver a pedir» solo si
 * la navegación lo da (Entregas encendida); con Entregas fuera del lanzamiento el botón no está.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class CourierRequestAgainTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun show(
        status: String,
        onRequestAgain: (() -> Unit)?,
    ) {
        composeRule.setContent {
            TindivoTheme {
                Tracking(
                    tracking =
                        tracking(
                            status,
                            cancelReason =
                                if (status ==
                                    "cancelled"
                                ) {
                                    "customer_cancelled"
                                } else {
                                    null
                                },
                        ),
                    cancel = CancelUiState(),
                    countdown = null,
                    nav = CourierDetailNav(onBack = {}, onRequestAgain = onRequestAgain),
                    actions = CancelActions({}, {}, {}, {}),
                )
            }
        }
        composeRule.waitForIdle()
    }

    private fun count(text: String) = composeRule.onAllNodesWithText(text)

    @Test
    fun `C2-001 apagada, una entrega entregada no ofrece pedir otra`() {
        show("delivered", onRequestAgain = null)
        count("Pedir otra entrega").assertCountEquals(0)
    }

    @Test
    fun `C2-001 apagada, una entrega cancelada no ofrece volver a pedir`() {
        show("cancelled", onRequestAgain = null)
        count("Volver a pedir").assertCountEquals(0)
    }

    @Test
    fun `encendida, la entregada ofrece pedir otra como hoy`() {
        show("delivered", onRequestAgain = {})
        count("Pedir otra entrega").assertCountEquals(1)
    }

    @Test
    fun `encendida, la cancelada ofrece volver a pedir como hoy`() {
        show("cancelled", onRequestAgain = {})
        count("Volver a pedir").assertCountEquals(1)
    }
}
