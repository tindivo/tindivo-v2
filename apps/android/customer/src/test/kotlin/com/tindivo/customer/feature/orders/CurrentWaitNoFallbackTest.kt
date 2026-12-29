package com.tindivo.customer.feature.orders

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.core.network.GeneratedJson
import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseData
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * C1-001, del JSON a la pantalla: se decodifica un detalle real en `pending_acceptance` con `pendingAcceptanceAt` de
 * hace un minuto y se pinta `OrderDetailScreen`.
 * - Con `currentWait` nulo, ausente o de un `kind` que esta versión no conoce, el detalle queda sin plazo y la pantalla
 *   no enseña «Quedan…», «Responde en hasta» ni «Confirmando…»: `pendingAcceptanceAt` no sirve para calcular uno.
 * - Con un plazo de aceptación válido, se enseña su cuenta atrás tal cual la manda el servidor.
 * - Con un plazo que el servidor ya da por vencido (`remainingSeconds` 0 y `totalMinutes` 0 o negativo), se conserva y
 *   se enseña vencido («Confirmando…»), sin cuenta atrás ni «Responde en hasta».
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class CurrentWaitNoFallbackTest {
    @get:Rule
    val composeRule = createComposeRule()

    /** El cuerpo `data` de `GET /customer/orders/{id}` en `pending_acceptance`, con [currentWait] tal cual (o sin él). */
    private fun decode(currentWait: String?): OrderDetailUi {
        val startedAt = Instant.now().minusSeconds(STARTED_SECONDS_AGO)
        val extra = currentWait?.let { ",\"currentWait\":$it" }.orEmpty()
        val inner =
            detailJson(status = "pending_acceptance")
                .substringAfter("{\"data\":")
                .trim()
                .removeSuffix("}")
                .trim()
                .removeSuffix("}")
                .plus(",\"pendingAcceptanceAt\":\"$startedAt\"$extra}")
        val data = GeneratedJson.json.decodeFromString(GetCustomerOrder200ResponseData.serializer(), inner)
        return requireNotNull(data.toDetailUi(anchorNanos = ANCLA)) { "el detalle no se pudo leer" }
    }

    private fun show(order: OrderDetailUi) {
        composeRule.setContent {
            TindivoTheme {
                OrderDetailScreen(
                    state = OrderDetailUiState.Loaded(order),
                    onRetry = {},
                    onOpenLink = {},
                    onBack = {},
                    nanoClock = { ANCLA },
                )
            }
        }
        composeRule.waitForIdle()
    }

    private fun assertNoCountdown(order: OrderDetailUi) {
        assertNull(order.currentWait)
        show(order)
        composeRule.onAllNodesWithText("Quedan", substring = true).assertCountEquals(0)
        composeRule.onAllNodesWithText("de 8 min").assertCountEquals(0)
        composeRule.onAllNodesWithText("Confirmando…").assertCountEquals(0)
    }

    @Test
    fun `C1-001 con currentWait nulo no se inventa un plazo de aceptacion`() = assertNoCountdown(decode("null"))

    @Test
    fun `C1-001 sin el campo currentWait no se inventa un plazo de aceptacion`() = assertNoCountdown(decode(null))

    @Test
    fun `C1-001 con un kind desconocido no se inventa un plazo de aceptacion`() =
        assertNoCountdown(
            decode(
                """{"kind":"algo_nuevo","startedAt":"2026-12-08T22:59:14Z","deadlineAt":"2026-12-08T23:07:14Z",""" +
                    """"totalMinutes":8,"remainingSeconds":480}""",
            ),
        )

    @Test
    fun `C1-001 con el plazo del servidor si se ensena su cuenta atras`() {
        val order =
            decode(
                """{"kind":"acceptance","startedAt":"2026-12-08T22:59:14Z","deadlineAt":"2026-12-08T23:07:14Z",""" +
                    """"totalMinutes":8,"remainingSeconds":480}""",
            )
        assertEquals(CurrentWait(WaitKind.Acceptance, 8, 480, ANCLA), order.currentWait)
        show(order)
        composeRule.onAllNodesWithText("Quedan 8:00").assertCountEquals(1)
        composeRule.onAllNodesWithText("de 8 min").assertCountEquals(1)
    }

    private fun assertShownExpired(total: Int) {
        val order =
            decode(
                """{"kind":"acceptance","startedAt":"2026-12-08T22:59:14Z","deadlineAt":"2026-12-08T23:07:14Z",""" +
                    """"totalMinutes":$total,"remainingSeconds":0}""",
            )
        assertEquals(CurrentWait(WaitKind.Acceptance, total, 0, ANCLA), order.currentWait)
        show(order)
        composeRule.onAllNodesWithText("Confirmando…").assertCountEquals(1)
        composeRule.onAllNodesWithText("Quedan", substring = true).assertCountEquals(0)
        composeRule.onAllNodesWithText("de $total min").assertCountEquals(0)
    }

    @Test
    fun `C1-001 un plazo con 0 min que el servidor ya da por vencido se ensena vencido`() = assertShownExpired(0)

    @Test
    fun `C1-001 un plazo con minutos negativos se ensena vencido, no se descarta`() = assertShownExpired(-1)

    private companion object {
        /** El pedido espera al negocio desde hace un minuto: una cuenta inventada desde ahí sería visible. */
        const val STARTED_SECONDS_AGO = 60L
    }
}
