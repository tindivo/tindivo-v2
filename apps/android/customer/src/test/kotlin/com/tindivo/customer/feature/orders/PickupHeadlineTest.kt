package com.tindivo.customer.feature.orders

import org.junit.Assert.assertEquals
import org.junit.Test

/** `delivered` solo es «recogido» en un pedido para recoger; el de delivery sigue con su titular. */
class PickupHeadlineTest {
    private val payment = PaymentFacts(prepaid = false, proofSent = false, verified = false)

    private fun hero(isPickup: Boolean) = headlineOf(OrderPhase.Delivered, "delivered", payment, isPickup)

    @Test
    fun `recojo entregado es PickedUp`() {
        assertEquals(OrderHeadline.Progress(OrderHero.PickedUp), hero(isPickup = true))
    }

    @Test
    fun `delivery entregado sigue en Delivered`() {
        assertEquals(OrderHeadline.Progress(OrderHero.Delivered), hero(isPickup = false))
    }
}
