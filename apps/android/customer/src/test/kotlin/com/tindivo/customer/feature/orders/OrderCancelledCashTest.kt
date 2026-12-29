package com.tindivo.customer.feature.orders

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.R
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * CA-TRK-11, del detalle a la pantalla: «No se te cobró nada» y «sin costo» solo se dicen en efectivo que nadie cobró.
 * En un recojo la caja cobra al aceptar (0224): si después se cancela, va el texto neutro, y tampoco el de «ya habías
 * enviado tu pago», porque pagó en el mostrador.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class OrderCancelledCashTest {
    @get:Rule
    val composeRule = createComposeRule()

    private var headline by mutableStateOf<OrderHeadline>(OrderHeadline.Progress(OrderHero.Received))

    private fun text(res: Int) = RuntimeEnvironment.getApplication().getString(res)

    private fun show(
        reason: String?,
        intent: String,
        verifiedAt: String?,
        method: String,
    ) {
        val order =
            detail(
                status = "cancelled",
                deliveryMethod = method,
                paymentIntent = intent,
                cancelReason = reason,
                paymentVerifiedAt = verifiedAt,
            ).toDetailUi()
        headline = checkNotNull(order).headline
        composeRule.waitForIdle()
    }

    private fun assertNeutral(
        reason: String?,
        body: Int,
    ) {
        composeRule.onNodeWithText(text(body)).assertExists("$reason")
        for (claim in listOf("No se te cobró", "sin costo", "ya habías enviado tu pago")) {
            composeRule.onAllNodesWithText(claim, substring = true).assertCountEquals(0)
        }
    }

    private fun start() = composeRule.setContent { TindivoTheme { OrderHeadlineBlock(headline) } }

    @Test
    fun `efectivo ya cobrado en caja y cancelado, sea cual sea el motivo, no dice que no se cobro`() {
        start()
        for (method in listOf("pickup", "delivery")) {
            for ((reason, body) in NEUTRAL + others(method)) {
                show(reason, "pending_cash", VERIFIED, method)
                assertNeutral(reason, body)
            }
        }
    }

    @Test
    fun `pago mixto, un metodo que la app no conoce o Yape en recojo no consta como no cobrado`() {
        start()
        for (intent in listOf("pending_mixed", "metodo_nuevo", "pending_yape")) {
            for ((reason, body) in NEUTRAL + others("pickup")) {
                for (verifiedAt in listOf(null, VERIFIED)) {
                    show(reason, intent, verifiedAt, "pickup")
                    assertNeutral(reason, body)
                }
            }
        }
    }

    @Test
    fun `efectivo que nadie cobro lo sigue diciendo, con la pastilla y sin repetir la frase en el texto`() {
        start()
        for ((reason, body) in FREE) {
            show(reason, "pending_cash", null, "delivery")
            composeRule.onNodeWithText(text(R.string.order_cancel_nothing_charged)).assertExists(reason)
            composeRule
                .onAllNodesWithText(text(R.string.order_cancel_nothing_charged), substring = true)
                .assertCountEquals(1)
            composeRule.onNodeWithText(text(body)).assertExists(reason)
        }
        for ((reason, body) in others("delivery")) {
            show(reason, "pending_cash", null, "delivery")
            assertNeutral(reason, body)
        }
    }

    private companion object {
        const val VERIFIED = "2026-12-27T15:10:00Z"

        val NEUTRAL: Map<String?, Int> =
            mapOf(
                "customer_cancelled" to R.string.order_cancel_customer_prepay_body,
                "validation_timeout" to R.string.order_cancel_unconfirmed_prepay_body,
                "business_cancelled" to R.string.order_cancel_business_prepay_body,
                "pending_acceptance_timeout" to R.string.order_cancel_no_response_prepay_body,
            )

        val FREE =
            mapOf(
                "customer_cancelled" to R.string.order_cancel_customer_body,
                "validation_timeout" to R.string.order_cancel_unconfirmed_body,
                "business_cancelled" to R.string.order_cancel_business_prepay_body,
                "pending_acceptance_timeout" to R.string.order_cancel_no_response_body,
            )

        /** Los motivos que nunca hablaron del cobro: su texto no cambia. */
        fun others(method: String): Map<String?, Int> {
            val noShow =
                if (method == "pickup") {
                    R.string.order_cancel_pickup_no_show_body
                } else {
                    R.string.order_cancel_delivery_no_show_body
                }
            return mapOf(
                "admin_cancelled" to R.string.order_cancel_admin_body,
                "prepay_timeout" to R.string.order_cancel_prepay_body,
                "proof_rejected_final" to R.string.order_cancel_proof_body,
                "no_show" to noShow,
                "motivo_nuevo" to R.string.order_cancel_generic_body,
                null to R.string.order_cancel_generic_body,
            )
        }
    }
}
