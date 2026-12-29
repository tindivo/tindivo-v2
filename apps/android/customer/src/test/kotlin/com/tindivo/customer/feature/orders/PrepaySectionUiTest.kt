package com.tindivo.customer.feature.orders

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/** La tarjeta de pago con captura opcional (CA-PAY-P3, CA-PAY-P4, CA-PAY-P8), con lo que manda `prepay-info`. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class PrepaySectionUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val payee = PrepayPayee(PayWallet.Yape, "987654321", "Rosa P.", null)

    private fun details(
        optional: Boolean = true,
        canUpload: Boolean = true,
        proofInReview: Boolean = false,
        paymentConfirmed: Boolean = false,
        lastTry: Boolean = false,
    ) = PrepayDetails(
        businessName = "Pollería Rosa",
        payee = payee,
        lastTry = lastTry,
        optional = optional,
        canUpload = canUpload,
        proofInReview = proofInReview,
        paymentConfirmed = paymentConfirmed,
    )

    private data class Shown(
        val details: PrepayDetails,
        val photo: String? = null,
        val send: SendState = SendState.Idle,
    )

    private var shown by mutableStateOf<Shown?>(null)

    private fun show(
        details: PrepayDetails,
        photo: String? = null,
        send: SendState = SendState.Idle,
    ) {
        shown = Shown(details, photo, send)
        composeRule.setContent {
            TindivoTheme {
                shown?.let {
                    Section(
                        PrepayUiState(
                            info = PrepayInfoState.Ready(it.details),
                            countdown = if (it.details.optional) null else PrepayCountdown.Remaining(10),
                            photo = it.photo,
                            send = it.send,
                        ),
                    )
                }
            }
        }
        composeRule.waitForIdle()
    }

    @Composable
    private fun Section(state: PrepayUiState) {
        PrepaySection(
            state = state,
            amount = "S/ 43.50",
            actions = PrepayActions(onForeground = {}),
            supportLink = null,
            onOpenLink = {},
        )
    }

    private fun count(text: String) = composeRule.onAllNodesWithText(text)

    @Test
    fun `CA-PAY-P3 se ve el titulo con el negocio, Subir captura y Pagare al motorizado`() {
        show(details())
        count("Paga a Pollería Rosa").assertCountEquals(1)
        count("Con Yape o Plin").assertCountEquals(1)
        count("Subir captura").assertCountEquals(1)
        count("Pagaré al motorizado al llegar").assertCountEquals(1)
        count("Paga tu pedido").assertCountEquals(0)
    }

    @Test
    fun `CA-PAY-P3 tocar Pagare al motorizado oculta el selector y se puede deshacer`() {
        show(details())
        composeRule.onNodeWithText("Pagaré al motorizado al llegar").performClick()
        count("Listo: le pagas al motorizado cuando llegue.").assertCountEquals(1)
        count("Pagaré al motorizado al llegar").assertCountEquals(0)
        count("Enviar comprobante").assertCountEquals(0)
        count("Adjunta la captura para enviar").assertCountEquals(0)
        // «Subir captura» queda como la salida que lo deshace.
        composeRule.onNodeWithText("Subir captura").performClick()
        count("Listo: le pagas al motorizado cuando llegue.").assertCountEquals(0)
        count("Pagaré al motorizado al llegar").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(1)
    }

    @Test
    fun `CA-PAY-P4 sin foto Enviar comprobante esta apagado y dice que falta la captura`() {
        show(details())
        composeRule.onNodeWithText("Enviar comprobante").assertIsNotEnabled()
        count("Adjunta la captura para enviar").assertCountEquals(1)
    }

    @Test
    fun `CA-PAY-P4 con foto Enviar comprobante esta habilitado`() {
        show(details(), photo = "content://captura/1")
        composeRule.onNodeWithText("Enviar comprobante").assertIsEnabled()
        count("Adjunta la captura para enviar").assertCountEquals(0)
    }

    /** Los botones naranjas que se pueden tocar: los de relleno `primary`, mirado en su borde izquierdo, sin letras. */
    private fun activePrimaries(): List<String> {
        val nodes = composeRule.onAllNodes(hasClickAction() and isEnabled())
        return nodes.fetchSemanticsNodes().indices.mapNotNull { index ->
            val image = nodes[index].captureToImage()
            val edge = image.toPixelMap()[EDGE_PX, image.height / 2]
            val texts = nodes[index].fetchSemanticsNode().config.getOrNull(SemanticsProperties.Text)
            texts?.joinToString { it.text }?.takeIf { edge == PRIMARY }
        }
    }

    @Test
    fun `CA-PAY-P4 sin foto hay un solo principal activo, Subir captura`() {
        show(details())
        for (optional in listOf(true, false)) {
            shown = Shown(details(optional = optional))
            composeRule.waitForIdle()
            assertEquals("opcional: $optional", listOf("Subir captura"), activePrimaries())
            composeRule.onNodeWithText("Enviar comprobante").assertIsNotEnabled()
        }
    }

    @Test
    fun `CA-PAY-P4 con foto el unico principal es el que la envia`() {
        show(details(), photo = PHOTO)
        assertEquals(listOf("Enviar comprobante"), activePrimaries())
        count("Cambiar").assertCountEquals(1)
    }

    @Test
    fun `CA-PAY-P4 al reenviar tambien hay un solo principal, con foto y sin ella`() {
        val uncertain = PrepayUiState(info = PrepayInfoState.Ready(details()), proofUncertain = true)
        val notSent = PrepayUiState(info = PrepayInfoState.Ready(details()), recordUnknown = true, tried = true)
        val cases =
            listOf(
                uncertain to "Subir captura",
                uncertain.copy(photo = PHOTO) to "Volver a enviar la captura",
                notSent to "Subir captura",
                notSent.copy(photo = PHOTO, send = SendState.Failed(SendProblem.Offline)) to "Reintentar",
                notSent.copy(photo = PHOTO, send = SendState.Failed(SendProblem.Unreadable)) to "Elegir otra captura",
                notSent.copy(send = SendState.Failed(SendProblem.Unreadable)) to "Subir captura",
            )
        var state by mutableStateOf(uncertain)
        composeRule.setContent { TindivoTheme { Section(state) } }
        for ((case, expected) in cases) {
            state = case
            composeRule.waitForIdle()
            assertEquals(listOf(expected), activePrimaries())
        }
    }

    @Test
    fun `si el fallo queda sin su foto se sigue leyendo y toca subir otra`() {
        show(details(), send = SendState.Failed(SendProblem.Rejected("Tu comprobante no fue válido.")))
        count("Tu comprobante no fue válido.").assertCountEquals(1)
        assertEquals(listOf("Subir captura"), activePrimaries())
        composeRule.onNodeWithText("Enviar comprobante").assertIsNotEnabled()
    }

    @Test
    fun `CA-PAY-P8 el aviso de privacidad se ve con el selector a la vista`() {
        show(details())
        count(
            "El restaurante y el motorizado asignado podrán ver esta captura. " +
                "Muestra solo esta operación y oculta información ajena al pago.",
        ).assertCountEquals(1)
        val notice =
            composeRule
                .onNodeWithText(
                    "El restaurante y el motorizado asignado podrán ver esta captura. " +
                        "Muestra solo esta operación y oculta información ajena al pago.",
                ).fetchSemanticsNode()
                .boundsInRoot.top
        val send =
            composeRule
                .onNodeWithText("Enviar comprobante")
                .fetchSemanticsNode()
                .boundsInRoot.top
        assertTrue("el aviso va encima de Enviar comprobante", notice < send)
    }

    @Test
    fun `CA-PAY-P8 el prepago normal tambien lleva el aviso y su titulo de siempre`() {
        show(details(optional = false))
        count("Paga tu pedido").assertCountEquals(1)
        count("Pagaré al motorizado al llegar").assertCountEquals(0)
        count("Enviar comprobante").assertCountEquals(1)
        count("Adjunta la captura para enviar").assertCountEquals(1)
    }

    @Test
    fun `CA-PAY-P3 con el pago confirmado solo se dice que el negocio lo confirmo`() {
        show(details(paymentConfirmed = true))
        count("El negocio confirmó tu pago.").assertCountEquals(1)
        count("Subir captura").assertCountEquals(0)
        count("Pagaré al motorizado al llegar").assertCountEquals(0)
    }

    @Test
    fun `CA-PAY-P3 con la captura en revision se avisa y no hay selector`() {
        show(details(proofInReview = true))
        count("Recibimos tu comprobante. El negocio lo está revisando.").assertCountEquals(1)
        count("Subir captura").assertCountEquals(0)
    }

    @Test
    fun `CAX-001c con el pago confirmado no hay cuenta, monto, Subir captura ni Pagare al motorizado`() {
        show(details(paymentConfirmed = true), photo = "content://captura/1")
        count("El negocio confirmó tu pago.").assertCountEquals(1)
        count("987654321").assertCountEquals(0)
        count("Rosa P.").assertCountEquals(0)
        count("S/ 43.50").assertCountEquals(0)
        count("Subir captura").assertCountEquals(0)
        count("Pagaré al motorizado al llegar").assertCountEquals(0)
        count("Enviar comprobante").assertCountEquals(0)
    }

    @Test
    fun `CA-PAY-12 sin permiso para subir no hay selector y se dice como pagar`() {
        show(details(canUpload = false))
        count("Le pagas al motorizado cuando llegue.").assertCountEquals(1)
        count("Subir captura").assertCountEquals(0)
        count("Pagaré al motorizado al llegar").assertCountEquals(0)
    }

    private companion object {
        const val PHOTO = "content://captura/1"

        /** Dentro de la píldora, antes de que empiece la letra. */
        const val EDGE_PX = 16
        val PRIMARY = Color(color = 0xFFC2410C)
    }
}
