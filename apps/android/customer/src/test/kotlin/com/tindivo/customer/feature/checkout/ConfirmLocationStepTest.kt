package com.tindivo.customer.feature.checkout

import org.junit.Assert.assertEquals
import org.junit.Test

/** CUS-CHK-009: qué hace un toque en «Confirmar pedido» según el permiso de ubicación y el diálogo del sistema. */
class ConfirmLocationStepTest {
    @Test
    fun `sin permiso y sin haber preguntado, el primer toque pide el permiso`() {
        assertEquals(
            ConfirmStep.AskPermission,
            confirmStep(asksForLocation = true, asked = false, waitingAnswer = false, granted = false),
        )
    }

    @Test
    fun `un segundo toque con el dialogo abierto no confirma, espera la respuesta`() {
        assertEquals(
            ConfirmStep.Ignore,
            confirmStep(asksForLocation = true, asked = true, waitingAnswer = true, granted = false),
        )
    }

    @Test
    fun `contestado el dialogo, el toque confirma aunque la persona haya negado`() {
        assertEquals(
            ConfirmStep.Confirm,
            confirmStep(asksForLocation = true, asked = true, waitingAnswer = false, granted = false),
        )
    }

    @Test
    fun `con permiso, o si el pedido no lee ubicacion, confirma sin preguntar`() {
        assertEquals(ConfirmStep.Confirm, confirmStep(true, asked = false, waitingAnswer = false, granted = true))
        assertEquals(ConfirmStep.Confirm, confirmStep(false, asked = false, waitingAnswer = false, granted = false))
    }
}

/** La línea sobre la ubicación sale solo antes del primer diálogo del sistema. */
class ConfirmLocationReasonTest {
    @Test
    fun `se explica solo si de ella depende pagar al recibir, no hay permiso y aun no se ha preguntado`() {
        assertEquals(true, confirmReasonVisible(payDependsOnLocation = true, asked = false, granted = false))
        assertEquals(false, confirmReasonVisible(payDependsOnLocation = true, asked = true, granted = false))
        assertEquals(false, confirmReasonVisible(payDependsOnLocation = true, asked = false, granted = true))
        assertEquals(false, confirmReasonVisible(payDependsOnLocation = false, asked = false, granted = false))
    }
}

/** La tarjeta de ubicación solo sale en delivery con pago al recibir: ni prepago ni recojo la necesitan. */
class NeedsLocationTest {
    @Test
    fun `solo la entrega a domicilio con pago al recibir lee la ubicacion`() {
        val delivery = CheckoutUiState(method = DeliveryChoice.Delivery)
        assertEquals(true, delivery.copy(pay = PayMethod.Cash).needsLocation())
        assertEquals(true, delivery.copy(pay = PayMethod.Yape).needsLocation())
        PayMethod.entries.filter { it != PayMethod.Cash && it != PayMethod.Yape }.forEach {
            assertEquals(false, delivery.copy(pay = it).needsLocation())
        }
        assertEquals(false, delivery.copy(pay = null).needsLocation())
        assertEquals(false, CheckoutUiState(method = DeliveryChoice.Pickup, pay = PayMethod.Cash).needsLocation())
    }
}
