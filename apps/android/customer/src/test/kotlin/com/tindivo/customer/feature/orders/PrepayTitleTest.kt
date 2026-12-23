package com.tindivo.customer.feature.orders

import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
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

    private val opened = mutableListOf<String>()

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
        // El prepago normal solo manda pagar si consta que queda tiempo (C1D-001).
        countdown: PrepayCountdown? = if (details.optional) null else PrepayCountdown.Remaining(10),
    ) {
        composeRule.setContent {
            TindivoTheme {
                PrepaySection(
                    state = PrepayUiState(info = PrepayInfoState.Ready(details), send = send, countdown = countdown),
                    amount = "S/ 43.50",
                    actions = PrepayActions(onForeground = {}),
                    supportLink = HELP,
                    onOpenLink = { opened += it },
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

    /** Ni una orden de pagar ni nada con qué hacerlo: el cliente transfiere fuera de la app y nadie lo pararía. */
    private fun assertExpiredWithoutPayment() {
        count("Se acabó el tiempo para pagar").assertCountEquals(1)
        count("Estamos revisando en qué quedó tu pedido.").assertCountEquals(1)
        count("Paga", substring = true).assertCountEquals(0)
        count("Ahora te toca pagar", substring = true).assertCountEquals(0)
        count("987654321").assertCountEquals(0)
        count("S/ 43.50", substring = true).assertCountEquals(0)
        count("Copia el número").assertCountEquals(0)
        count("Copiar").assertCountEquals(0)
        count("Ver QR").assertCountEquals(0)
        count("Enviar comprobante").assertCountEquals(0)
    }

    @Test
    fun `C1-007 vencido y sin captura no se ordena pagar ni quedan el numero, el monto o el QR`() {
        val conQr = PrepayPayee(PayWallet.Yape, "987654321", "Rosa P.", "https://ejemplo.test/qr.png")
        show(details(optional = false).copy(payee = conQr, lastTry = true), countdown = PrepayCountdown.Expired)
        assertExpiredWithoutPayment()
        count("Te queda 1 intento", substring = true).assertCountEquals(0)
    }

    @Test
    fun `C1-007 si la captura no se pudo enviar y ya vencio tampoco se ordena pagar`() {
        show(
            details(optional = false),
            send = SendState.Failed(SendProblem.Offline),
            countdown = PrepayCountdown.Expired,
        )
        assertExpiredWithoutPayment()
    }

    @Test
    fun `C1-007 vencido con los datos de pago sin cargar el titulo no dice Paga tu pedido`() {
        composeRule.setContent {
            TindivoTheme {
                PrepaySection(
                    state = PrepayUiState(info = PrepayInfoState.Loading, countdown = PrepayCountdown.Expired),
                    amount = "S/ 43.50",
                    actions = PrepayActions(onForeground = {}),
                    supportLink = HELP,
                    onOpenLink = { opened += it },
                )
            }
        }
        composeRule.waitForIdle()
        assertExpiredWithoutPayment()
    }

    @Test
    fun `C1-007 la cabecera solo dice Paga ahora mientras se puede pagar`() {
        val payNow = OrderHeadline.Progress(OrderHero.PayNow)
        val vivo = PrepayUiState(countdown = PrepayCountdown.Remaining(2))
        val vencido = PrepayUiState(countdown = PrepayCountdown.Expired)
        val enviada = PrepayUiState(countdown = PrepayCountdown.Expired, send = SendState.Sent)
        val preparando = OrderHeadline.Progress(OrderHero.Preparing)

        assertEquals(payNow, payNow.withPrepay(vivo))
        assertEquals(OrderHeadline.Progress(OrderHero.PaymentExpired), payNow.withPrepay(vencido))
        assertEquals(OrderHeadline.Progress(OrderHero.VerifyingProof), payNow.withPrepay(enviada))
        assertEquals(preparando, preparando.withPrepay(vencido))
    }

    @Test
    fun `C1-007 si el servidor ya no espera el pago la cabecera y la seccion no ordenan pagar`() {
        val cerrado = PrepayUiState(info = PrepayInfoState.NotAwaiting, send = SendState.Failed(SendProblem.Generic))
        assertEquals(
            OrderHeadline.Progress(OrderHero.PaymentExpired),
            OrderHeadline.Progress(OrderHero.PayNow).withPrepay(cerrado),
        )
        composeRule.setContent {
            TindivoTheme {
                PrepaySection(
                    state = cerrado,
                    amount = "S/ 43.50",
                    actions = PrepayActions(onForeground = {}),
                    supportLink = HELP,
                    onOpenLink = { opened += it },
                )
            }
        }
        composeRule.waitForIdle()
        count("Paga", substring = true).assertCountEquals(0)
        count("Tu pedido ya no está esperando el pago. Estamos actualizando su estado.").assertCountEquals(1)
    }

    @Test
    fun `C1-007 vencido con la captura subiendo se sigue viendo que sube, sin ordenar pagar`() {
        show(details(optional = false), send = SendState.Sending, countdown = PrepayCountdown.Expired)
        assertExpiredWithoutPayment()
        count("Subiendo…").assertCountEquals(1)
    }

    @Test
    fun `C1-007 el pago opcional no tiene plazo, asi que una cuenta vencida no lo retira`() {
        show(details(), countdown = PrepayCountdown.Expired)
        count("Se acabó el tiempo para pagar").assertCountEquals(0)
        count("Paga a Pollería Rosa").assertCountEquals(1)
        count("987654321", substring = true).assertCountEquals(1)
    }

    @Test
    fun `vencido, quien ya pago tiene como escribir a soporte`() {
        show(details(optional = false), countdown = PrepayCountdown.Expired)
        composeRule.onNodeWithText("Si ya pagaste, escríbenos").performClick()
        assertEquals(listOf(HELP), opened)
    }

    @Test
    fun `con el plazo vivo no se ofrece escribir por un pago hecho`() {
        show(details(optional = false))
        count("Si ya pagaste, escríbenos").assertCountEquals(0)
    }

    @Test
    fun `C1-007 el aviso de vencido es encabezado y se anuncia solo`() {
        show(details(optional = false), countdown = PrepayCountdown.Expired)
        composeRule.onAllNodes(hasText("Se acabó el tiempo para pagar") and isHeading()).assertCountEquals(1)
        val polite = SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        composeRule.onAllNodes(polite).assertCountEquals(1)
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

    private companion object {
        const val HELP = "https://wa.me/51900000000"
    }
}
