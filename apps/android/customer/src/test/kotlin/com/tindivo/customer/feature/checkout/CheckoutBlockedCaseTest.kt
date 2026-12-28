package com.tindivo.customer.feature.checkout

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.AppError
import com.tindivo.core.network.generated.model.GetCustomerProfile200ResponseData
import com.tindivo.customer.feature.cart.Cart
import com.tindivo.customer.support.SUPPORT_FALLBACK_WHATSAPP
import com.tindivo.customer.support.accountErrorHelpLink
import com.tindivo.customer.support.orderHelpLink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import java.io.IOException
import java.time.Instant

/**
 * PB-1: el pedido que bloquea solo se nombra mientras el último rechazo sea ese caso, y el WhatsApp de su vista lleva el
 * número del pedido.
 */
@RunWith(RobolectricTestRunner::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class CheckoutBlockedCaseTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val paymentBlocked =
        AppError.Known(
            ApiErrorCode.Conflict,
            409,
            "No puedes hacer un pedido nuevo.",
            reason = "payment_blocked",
            blockingShortId = SHORT_ID,
        )

    private fun rejection(
        reason: String?,
        detail: String,
    ) = AppError.Known(ApiErrorCode.ValidationError, 422, detail, reason = reason)

    private fun loaded(blocked: Boolean) =
        CheckoutData(
            profile =
                GetCustomerProfile200ResponseData(
                    fullName = "Rosa Quispe",
                    phone = null,
                    phoneVerified = false,
                    phoneVerifiedAt = null,
                    contraentregaBlocked = false,
                    blockedUntil = null,
                    blocked = blocked,
                ),
            addresses = emptyList(),
            business = null,
            lastIntent = null,
        )

    @Test
    fun `otro rechazo olvida el pedido que bloqueaba`() {
        val before = CheckoutUiState().withRejection(paymentBlocked)
        assertEquals(SHORT_ID, before.blockedShortId)
        val others =
            listOf(
                rejection("account_blocked", "Por razones operativas."),
                rejection(null, BLOCKED_BY_TEXT),
                rejection("prepay_required", "Debe ser con pago adelantado."),
                rejection("item_unavailable", "Un plato ya no está."),
                AppError.Network(IOException("sin red")),
            )
        for (error in others) {
            assertNull("$error", before.withRejection(error).blockedShortId)
        }
    }

    @Test
    fun `una carga nueva olvida el pedido y el texto del bloqueo anterior`() {
        val byPayment = CheckoutUiState().withRejection(paymentBlocked)
        val byText = CheckoutUiState().withRejection(rejection(null, BLOCKED_BY_TEXT))
        assertEquals(BLOCKED_BY_TEXT, byText.blockedDetail)
        for (blocked in listOf(true, false)) {
            for (before in listOf(byPayment, byText)) {
                val after = before.withLoaded(loaded(blocked), Cart("n", "Pollería", emptyList()), Instant.EPOCH)

                assertEquals(if (blocked) CheckoutPhase.Blocked else CheckoutPhase.Form, after.phase)
                assertNull(after.blockedShortId)
                assertNull(after.blockedDetail)
            }
        }
    }

    @Test
    fun `el WhatsApp del bloqueo por pago lleva el numero del pedido y la firma de la cuenta`() {
        // El nombre del checkout se puede editar para quien recibe: no es quien escribe.
        val state = CheckoutUiState(name = "Luis Recibe", businessName = "Otro negocio").withRejection(paymentBlocked)

        // Sin negocio: el de la pantalla es el de la bolsa de ahora, no el del pedido que bloquea.
        assertEquals(
            orderHelpLink(SUPPORT_FALLBACK_WHATSAPP, SHORT_ID, businessName = null, customerName = "Rosa Quispe"),
            whatsappOf(state),
        )
    }

    @Test
    fun `el WhatsApp de la cuenta en pausa sigue sin pedido`() {
        assertEquals(
            accountErrorHelpLink(SUPPORT_FALLBACK_WHATSAPP),
            whatsappOf(CheckoutUiState(phase = CheckoutPhase.Blocked, name = "Rosa Quispe")),
        )
    }

    @Test
    fun `CA-CHK-11 el bloqueo por pago lleva al pedido que bloquea`() {
        var state by mutableStateOf(CheckoutUiState().withRejection(paymentBlocked))
        val opened = mutableListOf<String>()
        var asked = 0
        var handled = 0
        show(
            state = { state },
            actions = checkoutActions(onOpenOrder = { opened += it }, onOpenOrders = { opened += "Mis pedidos" }),
            form = formActions(onFind = { asked++ }, onHandled = { handled++ }),
        )

        composeRule.onNodeWithText("Ver el pedido #$SHORT_ID").performClick()
        assertEquals(1, asked)

        state = state.copy(blockingOrder = BlockingOrder.Searching)
        composeRule.onNodeWithText("Buscando tu pedido…").assertIsNotEnabled()

        state = state.copy(blockingOrder = BlockingOrder.Found("un-id"))
        composeRule.waitForIdle()
        assertEquals(listOf("un-id"), opened)
        assertEquals(1, handled)

        state = state.copy(blockingOrder = null)
        composeRule.waitForIdle()
        state = state.copy(blockingOrder = BlockingOrder.NotFound)
        composeRule.waitForIdle()
        assertEquals(listOf("un-id", "Mis pedidos"), opened)
        assertEquals(2, handled)
    }

    @Test
    fun `la cuenta en pausa no ofrece ningun pedido`() {
        show(state = { CheckoutUiState(phase = CheckoutPhase.Blocked) })
        composeRule.onAllNodesWithText("Ver el pedido", substring = true).assertCountEquals(0)
    }

    /**
     * La restricción pudo venir con el número: la vista no atribuye faltas ni incidentes (C2-003).
     * Las dos entradas: el perfil ya bloqueado y el rechazo del pedido.
     */
    @Test
    fun `la cuenta en pausa no atribuye incidentes`() {
        val bag = Cart("n", "Pollería", emptyList())
        val byProfile = CheckoutUiState().withLoaded(loaded(blocked = true), bag, Instant.EPOCH)
        val byRejection = CheckoutUiState().withRejection(rejection("account_blocked", "Por incidentes reiterados."))
        var state by mutableStateOf(byProfile)
        show(state = { state })
        for (blocked in listOf(byProfile, byRejection)) {
            state = blocked
            composeRule.waitForIdle()
            composeRule.onNodeWithText("Tu cuenta está en pausa por ahora.").assertExists()
            composeRule.onNodeWithText("Si crees que hubo un error, escríbenos por WhatsApp.").assertExists()
            for (blame in listOf("incidente", "reiterad", "falta", "entregas")) {
                composeRule.onAllNodesWithText(blame, substring = true, ignoreCase = true).assertCountEquals(0)
            }
        }
    }

    private fun show(
        state: () -> CheckoutUiState,
        actions: CheckoutActions = checkoutActions(),
        form: CheckoutFormActions = formActions(),
    ) {
        composeRule.setContent {
            CompositionLocalProvider(
                LocalSupportNumber provides SUPPORT_FALLBACK_WHATSAPP,
                LocalAccountName provides "Rosa Quispe",
            ) {
                TindivoTheme {
                    CheckoutScreen(state = state(), actions = actions, form = form, sessionSignedIn = { true })
                }
            }
        }
    }

    /** Toca «Escribir por WhatsApp» en el checkout bloqueado de [state] y devuelve el enlace que se abrió. */
    private fun whatsappOf(state: CheckoutUiState): String {
        val opened = mutableListOf<String>()
        val uriHandler =
            object : UriHandler {
                override fun openUri(uri: String) {
                    opened += uri
                }
            }
        composeRule.setContent {
            CompositionLocalProvider(
                LocalUriHandler provides uriHandler,
                LocalSupportNumber provides SUPPORT_FALLBACK_WHATSAPP,
                LocalAccountName provides "Rosa Quispe",
            ) {
                TindivoTheme {
                    CheckoutScreen(
                        state = state,
                        actions = checkoutActions(),
                        form = formActions(),
                        sessionSignedIn = { true },
                    )
                }
            }
        }
        composeRule.onNodeWithText("Escribir por WhatsApp").performClick()
        return opened.single()
    }

    private fun checkoutActions(
        onOpenOrder: (String) -> Unit = {},
        onOpenOrders: () -> Unit = {},
    ) = CheckoutActions(
        onBack = {},
        onOrderOpened = { _, _ -> },
        onOpenOrders = onOpenOrders,
        onSignIn = {},
        onSeeBusinesses = {},
        onOpenOrder = onOpenOrder,
    )

    private fun formActions(
        onFind: () -> Unit = {},
        onHandled: () -> Unit = {},
    ) = CheckoutFormActions(
        onSetMethod = {},
        onSelectAddress = {},
        onName = {},
        onNote = {},
        onSelectPay = {},
        onSelectCash = {},
        onRetryQuote = {},
        onRetryLoad = {},
        onConfirm = {},
        onOrdersOpened = {},
        onAcknowledge = {},
        sheets = CheckoutSheetActions({}, {}, {}, {}, {}, {}, onProfileCompleted = {}),
        onFindBlockingOrder = onFind,
        onBlockingOrderHandled = onHandled,
    )

    private companion object {
        const val SHORT_ID = "AB2CD3EF"
        const val BLOCKED_BY_TEXT = "Tu cuenta está bloqueada por incidentes."
    }
}
