package com.tindivo.customer.feature.orders

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.core.network.GeneratedJson
import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseData
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * Rechazo rápido: tras enviar la captura, la relectura del detalle falla y el negocio la rechaza antes de la siguiente
 * lectura buena. El detalle nunca ve `validando`: pasa de `awaiting_payment` (intento 0) a `awaiting_payment` (intento 1,
 * rechazado). Aun así la pantalla vuelve a pedir cómo pagar, y la sección deja «Captura enviada» y enseña otra vez el
 * importe con el aviso del último intento.
 *
 * `load` es un doble que hace lo que hace `PrepayViewModel.load` con una captura enviada (lo prueba
 * `PrepayViewModelSendTest`): suelta el «enviado» y vuelve a leer `prepay-info`, que ahora dice que queda un intento.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class PrepayRejectedFastTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun order(
        proofAttempt: Int,
        proofStatus: String?,
    ): OrderDetailUi {
        val status = proofStatus?.let { "\"$it\"" } ?: "null"
        val inner =
            detailJson(status = "awaiting_payment")
                .replace("\"paymentIntent\":\"pending_cash\"", "\"paymentIntent\":\"prepaid\"")
                .replace("\"proofAttempt\":0", "\"proofAttempt\":$proofAttempt")
                .replace("\"paymentProofStatus\":null", "\"paymentProofStatus\":$status")
                .substringAfter("{\"data\":")
                .trim()
                .removeSuffix("}")
                .trim()
        val data = GeneratedJson.json.decodeFromString(GetCustomerOrder200ResponseData.serializer(), inner)
        return requireNotNull(data.toDetailUi(anchorNanos = 0L)) { "el detalle no se pudo leer" }
    }

    private fun details(lastTry: Boolean) =
        PrepayDetails(
            businessName = "Pollería Rosa",
            payee = PrepayPayee(PayWallet.Yape, "987654321", "Rosa P.", null),
            lastTry = lastTry,
        )

    @Test
    fun `rechazo rapido sin pasar por validando, la seccion vuelve con el importe y el ultimo intento`() {
        var detail by mutableStateOf(order(proofAttempt = 0, proofStatus = null))
        var prepay by mutableStateOf(PrepayUiState())
        var serverLastTry = false
        var loads = 0
        val load = {
            loads++
            prepay =
                PrepayUiState(
                    info = PrepayInfoState.Ready(details(serverLastTry)),
                    countdown = PrepayCountdown.Remaining(10),
                    send = SendState.Idle,
                )
        }
        composeRule.setContent {
            TindivoTheme {
                OrderDetailScreen(
                    state = OrderDetailUiState.Loaded(detail),
                    onRetry = {},
                    onOpenLink = {},
                    onBack = {},
                    prepay = prepay,
                    prepayActions = PrepayActions(load = load, onForeground = {}),
                    nanoClock = { 0L },
                )
            }
        }
        composeRule.waitForIdle()
        assertEquals(1, loads)

        // Se envió la captura; la relectura del detalle falló: el detalle sigue igual.
        prepay = prepay.copy(send = SendState.Sent)
        composeRule.waitForIdle()
        composeRule.onAllNodesWithText("Captura enviada").assertCountEquals(1)

        // El negocio la rechazó y la siguiente lectura buena ya trae el intento 1, sin haber visto `validando`.
        serverLastTry = true
        detail = order(proofAttempt = 1, proofStatus = "rejected")
        composeRule.waitForIdle()

        assertEquals(2, loads)
        composeRule.onAllNodesWithText("Captura enviada").assertCountEquals(0)
        composeRule.onAllNodesWithText("Transfiere exacto").assertCountEquals(1)
        composeRule
            .onAllNodesWithText("Tu comprobante no fue válido. Revisa e intenta de nuevo. Te queda 1 intento.")
            .assertCountEquals(1)

        // Otra lectura con el mismo intento no vuelve a pedir: no hay bucle.
        detail = order(proofAttempt = 1, proofStatus = "rejected")
        composeRule.waitForIdle()
        assertEquals(2, loads)
    }
}
