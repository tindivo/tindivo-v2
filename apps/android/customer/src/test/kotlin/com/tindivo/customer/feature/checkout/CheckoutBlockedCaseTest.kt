package com.tindivo.customer.feature.checkout

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.junit4.createComposeRule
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
                val after = before.withLoaded(loaded(blocked), Cart("n", "Pollería", emptyList()))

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
                    CheckoutScreen(state = state, actions = noActions, form = noForm, sessionSignedIn = { true })
                }
            }
        }
        composeRule.onNodeWithText("Escribir por WhatsApp").performClick()
        return opened.single()
    }

    private val noActions =
        CheckoutActions(onBack = {}, onOrderOpened = {}, onOpenOrders = {}, onSignIn = {}, onSeeBusinesses = {})

    private val noForm =
        CheckoutFormActions(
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
        )

    private companion object {
        const val SHORT_ID = "AB2CD3EF"
        const val BLOCKED_BY_TEXT = "Tu cuenta está bloqueada por incidentes."
    }
}
