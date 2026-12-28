package com.tindivo.customer.feature.orders

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.generated.model.GetPrepayInfo200ResponseData
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.io.IOException

/**
 * Lo que dice la tarjeta de pago según lo que contesta el servidor. C1P-R1-001: si no se sabe si el negocio puede confirmar el
 * ingreso (`canConfirmDeliveryPayment` da `null`), la API retira número y QR y deja `proofOptional=true`: no se invita a
 * transferir, tampoco a quien se guardó el número de antes.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
internal class PrepayLiveScreenTest : PrepayLiveScreenBase() {
    private fun assertInvitesToPay() {
        count("Paga a Pollería Rosa").assertCountEquals(1)
        count("Con Yape o Plin").assertCountEquals(1)
        count("987654321").assertCountEquals(1)
        count("Subir captura").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)
    }

    private fun assertDoesNotInviteToPay(
        title: String = "Espera antes de pagar",
        help: String = "Si ya pagaste, escríbenos",
    ) {
        for (invitation in INVITATIONS) count(invitation).assertCountEquals(0)
        count(title).assertCountEquals(1)
        count(help).assertCountEquals(1)
    }

    private fun pickPhoto() {
        composeRule.runOnIdle { checkNotNull(opened).onPhotoPicked("content://captura/1") }
        composeRule.waitForIdle()
    }

    @Test
    fun `C1P-R1-001 disponible, incierta y disponible otra vez, con el pedido abierto`() {
        answer(AVAILABLE)
        mount(order)
        assertInvitesToPay()

        poll(UNCERTAIN)
        assertDoesNotInviteToPay()
        count("Le pagas al motorizado cuando llegue.").assertCountEquals(1)
        count("Subir captura").assertCountEquals(0)

        // La tarjeta sigue preguntando: vuelve sola, sin tocar nada.
        poll(UNCERTAIN)
        assertDoesNotInviteToPay()
        poll(AVAILABLE)
        assertInvitesToPay()
    }

    @Test
    fun `C1P-R1-001 al reabrir el pedido con la capacidad incierta tampoco, y al reabrirlo ya disponible si`() {
        answer(AVAILABLE)
        mount(order)
        assertInvitesToPay()

        answer(UNCERTAIN)
        reopen()
        assertDoesNotInviteToPay()

        answer(AVAILABLE)
        reopen()
        assertInvitesToPay()
    }

    @Test
    fun `con los intentos agotados hay una sola indicacion, pagarle al motorizado, con cuenta o sin ella`() {
        answer(EXHAUSTED)
        mount(order)
        assertDoesNotInviteToPay(title = "No se aceptó tu captura")
        count("Le pagas al motorizado cuando llegue.").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)

        poll(EXHAUSTED.withoutAccount())
        assertDoesNotInviteToPay(title = "No se aceptó tu captura")
        count("Le pagas al motorizado cuando llegue.").assertCountEquals(1)
    }

    @Test
    fun `a quien ya eligio su captura y pierde la cuenta no se le dice que le pague al motorizado`() {
        answer(AVAILABLE)
        mount(order)
        pickPhoto()
        count("Enviar comprobante").assertCountEquals(1)

        poll(UNCERTAIN)
        assertDoesNotInviteToPay(title = "Tu captura no se envió", help = "Escríbenos por WhatsApp")
        count("No transfieras de nuevo. Escríbenos para revisarlo.").assertCountEquals(1)
        count("al motorizado").assertCountEquals(0)

        // Vuelve la cuenta: la captura elegida sigue ahí para enviarla.
        poll(AVAILABLE)
        count("Enviar comprobante").assertCountEquals(1)
        count("Adjunta la captura para enviar").assertCountEquals(0)
    }

    @Test
    fun `a quien ya eligio su captura y dejan de ofrecerle el pago se le avisa y la conserva`() {
        answer(AVAILABLE)
        mount(order)
        pickPhoto()

        // Sigue preguntando, y volver a cargar el pedido tampoco la borra.
        repeat(2) {
            poll(NOT_CONFIRMABLE)
            assertDoesNotInviteToPay(title = "Tu captura no se envió", help = "Escríbenos por WhatsApp")
            count("No transfieras de nuevo. Escríbenos para revisarlo.").assertCountEquals(1)
            count("al motorizado").assertCountEquals(0)
            composeRule.runOnIdle { checkNotNull(opened).load() }
            composeRule.waitForIdle()
        }

        poll(AVAILABLE)
        count("987654321").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(1)
        count("Adjunta la captura para enviar").assertCountEquals(0)
    }

    @Test
    fun `si dejan de ofrecer el pago a quien elige pagarle al motorizado, la tarjeta dice eso`() {
        answer(AVAILABLE)
        mount(order)
        pickPhoto()
        composeRule.onNodeWithText("Pagaré al motorizado al llegar").performScrollTo().performClick()

        poll(NOT_CONFIRMABLE)

        assertDoesNotInviteToPay()
        count("Le pagas al motorizado cuando llegue.").assertCountEquals(1)
        count("Tu captura no se envió").assertCountEquals(0)
    }

    @Test
    fun `sin captura elegida, o con el pedido terminado, la tarjeta se quita como antes`() {
        answer(AVAILABLE)
        mount(order)
        poll(NOT_CONFIRMABLE)
        assertNoCard()

        answer(AVAILABLE)
        reopen()
        pickPhoto()
        poll(NOT_CONFIRMABLE.copy(status = "delivered"))
        assertNoCard()
    }

    private fun assertNoCard() {
        for (text in INVITATIONS + "Espera antes de pagar" + "Tu captura no se envió" + "Subir captura") {
            count(text).assertCountEquals(0)
        }
    }

    @Test
    fun `Pagare al motorizado se recuerda si la cuenta desaparece y vuelve`() {
        answer(AVAILABLE)
        mount(order)
        composeRule.onNodeWithText("Pagaré al motorizado al llegar").performScrollTo().performClick()
        count("Listo: le pagas al motorizado cuando llegue.").assertCountEquals(1)

        poll(UNCERTAIN)
        assertDoesNotInviteToPay()
        poll(AVAILABLE)
        count("Listo: le pagas al motorizado cuando llegue.").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(0)
    }

    @Test
    fun `el prepago obligatorio sin cuenta publicada no manda transferir y deja subir la captura`() {
        answer(prepayInfo().withoutAccount())
        mount(prepaidOrder(totalMinutes = 15))
        assertDoesNotInviteToPay()
        count("Paga tu pedido").assertCountEquals(0)
        count("Ahora te toca pagar").assertCountEquals(0)
        count("Paga ahora").assertCountEquals(0)
        count("al motorizado").assertCountEquals(0)
        count(NO_ACCOUNT_YET).assertCountEquals(1)
        count("¿Ya pagaste? Sube tu captura").assertCountEquals(1)
        count("Te quedan 15 min").assertCountEquals(1)
    }

    @Test
    fun `el prepago obligatorio sin cuenta sigue preguntando y la ensena cuando aparece, con la captura elegida`() {
        answer(prepayInfo().withoutAccount())
        mount(prepaidOrder(totalMinutes = 15))
        pickPhoto()

        poll(prepayInfo().withoutAccount())
        assertDoesNotInviteToPay()

        // Un corte no la cambia ni detiene la consulta.
        poll(ApiResult.Failure(AppError.Network(IOException("sin red"))))
        assertDoesNotInviteToPay()

        poll(prepayInfo())
        count("Paga tu pedido").assertCountEquals(1)
        count("Paga ahora").assertCountEquals(1)
        count("987654321").assertCountEquals(1)
        count("Te quedan 15 min").assertCountEquals(1)
        count("Adjunta la captura para enviar").assertCountEquals(0)

        // Con la cuenta a la vista ya no hace falta preguntar: del prepago avisa el detalle del pedido.
        val asked = gateway.count("info")
        polls.trySend(Unit)
        composeRule.waitForIdle()
        assertEquals(asked, gateway.count("info"))
    }

    @Test
    fun `el prepago obligatorio sin cuenta pregunta en el acto al volver a la app, una sola vez`() {
        answer(prepayInfo().withoutAccount())
        mount(prepaidOrder(totalMinutes = 15))
        val asked = gateway.count("info")

        // STARTED y RESUMED; nadie deja pasar el intervalo.
        answer(prepayInfo())
        composeRule.runOnIdle { repeat(2) { checkNotNull(opened).onForeground() } }
        composeRule.waitForIdle()

        count("Paga tu pedido").assertCountEquals(1)
        count("987654321").assertCountEquals(1)
        assertEquals(asked + 1, gateway.count("info"))
    }

    @Test
    fun `el prepago obligatorio sin cuenta deja de preguntar si el pedido ya no espera el pago`() {
        answer(prepayInfo().withoutAccount())
        mount(prepaidOrder(totalMinutes = 15))

        poll(prepayInfo(status = "cancelled").withoutAccount())
        count("Espera antes de pagar").assertCountEquals(0)
        count("Tu pedido ya no está esperando el pago.").assertCountEquals(1)

        val asked = gateway.count("info")
        polls.trySend(Unit)
        composeRule.waitForIdle()
        assertEquals(asked, gateway.count("info"))
    }

    @Test
    fun `el prepago obligatorio con cuenta sigue diciendo a quien pagar`() {
        answer(prepayInfo())
        mount(prepaidOrder(totalMinutes = 15))
        count("Paga tu pedido").assertCountEquals(1)
        count("Paga ahora").assertCountEquals(1)
        count("987654321").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)
    }

    @Test
    fun `C1P-R1-001 sin cuenta publicada no se manda pagar, y quien ya pago puede subir su captura`() {
        answer(AVAILABLE.withoutAccount())
        mount(order)
        assertDoesNotInviteToPay()
        count(NO_ACCOUNT_YET).assertCountEquals(1)
        count("¿Ya pagaste? Sube tu captura").assertCountEquals(1)

        composeRule.onNodeWithText("Pagaré al motorizado al llegar").performScrollTo().performClick()
        count("Listo: le pagas al motorizado cuando llegue.").assertCountEquals(1)
    }

    @Test
    fun `C1P-R1-001 sin cuenta, el pago confirmado y la captura en revision siguen diciendolo`() {
        answer(UNCERTAIN.copy(proofAttempt = 1, paymentProofStatus = "pending"))
        mount(order)
        count("Captura enviada").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)

        poll(UNCERTAIN.copy(paymentVerifiedAt = "2026-12-28T15:00:00Z"))
        count("Pago confirmado").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)
    }

    private companion object {
        const val NO_ACCOUNT_YET = "Todavía no vemos a qué número pagar. Cuando lo sepamos, aquí verás cómo pagar."

        /** Todo lo que manda o enseña cómo transferir. */
        val INVITATIONS =
            listOf(
                "Paga a ",
                "Con Yape o Plin",
                "Transfiere exacto",
                "Copia el número",
                "en Yape",
                "987654321",
                "Ver QR",
            )

        val AVAILABLE = prepayInfo(status = "preparing", proofOptional = true)

        /** Lo que manda `prepay-info` con `confirmable = null`: sin cuenta ni permiso de subir, pero aún opcional. */
        val UNCERTAIN = prepayInfo(status = "preparing", proofOptional = true, canUploadProof = false).withoutAccount()

        /** Lo que manda con `confirmable = false`: ni oferta ni permiso de subir. */
        val NOT_CONFIRMABLE = prepayInfo(status = "preparing", canUploadProof = false).withoutAccount()

        val EXHAUSTED =
            prepayInfo(
                status = "preparing",
                proofOptional = true,
                canUploadProof = false,
                proofAttempt = 2,
                paymentProofStatus = "rejected",
            )

        fun GetPrepayInfo200ResponseData.withoutAccount() = copy(yapeNumber = null, qrUrl = null, paymentQr = null)
    }
}
