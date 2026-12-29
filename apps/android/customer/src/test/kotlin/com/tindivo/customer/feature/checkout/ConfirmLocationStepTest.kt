package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.PayMethod
import org.junit.Assert.assertEquals
import org.junit.Test
import java.math.BigDecimal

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

/** CA-CHK-16: siempre que se vaya a pedir la ubicación se explica antes, y solo antes del primer diálogo del sistema. */
class ConfirmLocationReasonTest {
    @Test
    fun `se explica solo sin permiso y si aun no se ha preguntado`() {
        LocationReason.entries.forEach { reason ->
            assertEquals(reason, confirmReason(reason, asked = false, granted = false))
            assertEquals(null, confirmReason(reason, asked = true, granted = false))
            assertEquals(null, confirmReason(reason, asked = false, granted = true))
        }
        assertEquals(null, confirmReason(null, asked = false, granted = false))
    }

    private fun quoted(vararg methods: PayMethod) =
        QuoteView(
            subtotal = BigDecimal("53.50"),
            deliveryFee = BigDecimal("4.00"),
            nominalDeliveryFee = BigDecimal("4.00"),
            freeDelivery = false,
            freeReason = null,
            far = false,
            total = BigDecimal("57.50"),
            prepayThreshold = BigDecimal("80.00"),
            options = methods.map { PayOption(it, true, null) },
            cash = null,
            lineTotals = listOf(BigDecimal("53.50")),
        )

    @Test
    fun `con una cotizacion lista, se pide si y solo si se explica`() {
        val quotes =
            listOf(
                quoted(PayMethod.Cash, PayMethod.Yape),
                quoted(PayMethod.Cash, PayMethod.Yape, PayMethod.Prepaid),
                quoted(PayMethod.Prepaid),
                quoted(),
            )
        val base = CheckoutUiState(quoteStatus = QuoteStatus.Ready)
        val states =
            quotes
                .flatMap { quote -> listOf(true, false).map { base.copy(quote = quote, previousPurchase = it) } }
                .flatMap { state -> DeliveryChoice.entries.map { state.copy(method = it) } }
                .flatMap { state -> (PayMethod.entries + null).map { state.copy(pay = it) } }
        states.forEach { assertEquals("$it", it.asksForLocation(), it.locationReason() != null) }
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
