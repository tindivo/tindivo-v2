package com.tindivo.customer.feature.orders

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * C1-004: con el pago ya confirmado por el negocio, o con la captura enviada y todavía sin revisar, la sección completa
 * del pago único no ordena pagar: ni «Paga a…» en el título ni «Con Yape o Plin» debajo.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class PrepayTitleTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun details(
        proofInReview: Boolean = false,
        paymentConfirmed: Boolean = false,
        optional: Boolean = true,
    ) = PrepayDetails(
        businessName = "Pollería Rosa",
        payee = PrepayPayee(PayWallet.Yape, "987654321", "Rosa P.", null),
        lastTry = false,
        optional = optional,
        canUpload = !proofInReview && !paymentConfirmed,
        proofInReview = proofInReview,
        paymentConfirmed = paymentConfirmed,
    )

    private fun show(
        details: PrepayDetails,
        send: SendState = SendState.Idle,
        countdown: PrepayCountdown? = null,
    ) {
        composeRule.setContent {
            TindivoTheme {
                PrepaySection(
                    state = PrepayUiState(info = PrepayInfoState.Ready(details), send = send, countdown = countdown),
                    amount = "S/ 43.50",
                    actions = PrepayActions(onForeground = {}),
                )
            }
        }
        composeRule.waitForIdle()
    }

    private fun count(
        text: String,
        substring: Boolean = false,
    ) = composeRule.onAllNodesWithText(text, substring = substring)

    private fun assertNoPayInstruction() {
        count("Paga", substring = true).assertCountEquals(0)
        count("Con Yape o Plin").assertCountEquals(0)
    }

    @Test
    fun `C1-004 con el pago confirmado el titulo dice que el negocio lo confirmo, no Paga a`() {
        show(details(paymentConfirmed = true))
        assertNoPayInstruction()
        count("Pago confirmado").assertCountEquals(1)
        count("El negocio confirmó tu pago.").assertCountEquals(1)
    }

    @Test
    fun `C1-004 con la captura en revision el titulo no ordena pagar`() {
        show(details(proofInReview = true))
        assertNoPayInstruction()
        count("Captura enviada").assertCountEquals(1)
        count("Recibimos tu comprobante. El negocio lo está revisando.").assertCountEquals(1)
    }

    @Test
    fun `C1-004 recien enviada desde aqui tampoco ordena pagar`() {
        show(details(), send = SendState.Sent)
        assertNoPayInstruction()
        count("Captura enviada").assertCountEquals(1)
    }

    @Test
    fun `C1-004 en el prepago normal con la captura enviada el titulo dice Captura enviada`() {
        show(details(optional = false), send = SendState.Sent)
        count("Paga tu pedido").assertCountEquals(0)
        count("Captura enviada").assertCountEquals(1)
    }

    @Test
    fun `C1-004 en el prepago normal con la captura enviada la seccion no ordena pagar`() {
        // Aunque la cuenta diga vencido: con la captura ya enviada, el plazo de subirla no es lo que importa.
        show(details(optional = false), send = SendState.Sent, countdown = PrepayCountdown.Expired)
        count("Paga", substring = true).assertCountEquals(0)
        count("Ahora te toca pagar", substring = true).assertCountEquals(0)
        count("Se acabó el tiempo para pagar").assertCountEquals(0)
        count("Transfiere exacto").assertCountEquals(0)
        count("S/ 43.50", substring = true).assertCountEquals(0)
        count("Recibimos tu comprobante. El negocio lo está revisando.").assertCountEquals(1)
    }

    @Test
    fun `el prepago normal sin enviar sigue diciendo Paga tu pedido con el importe`() {
        show(details(optional = false))
        count("Paga tu pedido").assertCountEquals(1)
        count("Ahora te toca pagar", substring = true).assertCountEquals(1)
        count("Transfiere exacto").assertCountEquals(1)
    }

    @Test
    fun `sin pago ni captura el titulo sigue siendo Paga a con Yape o Plin`() {
        show(details())
        count("Paga a Pollería Rosa").assertCountEquals(1)
        count("Con Yape o Plin").assertCountEquals(1)
    }
}
