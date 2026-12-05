package com.tindivo.customer.feature.orders

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.UUID

/** «Dilo al recoger»: solo un pedido de recojo con la bolsa lista en el mostrador. */
internal class PickupSayItTest {
    private val ready =
        OrderDetailUi(
            id = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01"),
            shortId = "ABCD2345",
            businessName = "La Florencia",
            phase = OrderPhase.Active(TrackingStep.OnTheWay),
            headline = OrderHeadline.Progress(OrderHero.ReadyForPickup),
            isPickup = true,
            lines = emptyList(),
            deliveryFee = "S/ 0.00",
            total = "S/ 53.50",
            totalPaid = true,
            cash = null,
            address = null,
            reference = null,
            customerNotes = null,
            driver = null,
            appealViaSupport = false,
            etaStage = EtaStage.ReadyForPickup,
        )

    @Test
    fun `recojo listo muestra solo el numero del pedido`() {
        assertEquals(PickupSayIt(shortId = "ABCD2345"), pickupSayItOf(ready))
    }

    @Test
    fun `un pedido de delivery nunca la muestra`() {
        assertNull(pickupSayItOf(ready.copy(isPickup = false)))
        assertNull(pickupSayItOf(ready.copy(isPickup = false, headline = OrderHeadline.Progress(OrderHero.OnTheWay))))
    }

    @Test
    fun `recojo en otro estado no la muestra`() {
        assertNull(pickupSayItOf(ready.copy(etaStage = EtaStage.InProgress)))
        assertNull(
            pickupSayItOf(
                ready.copy(
                    phase = OrderPhase.Active(TrackingStep.Preparing),
                    headline = OrderHeadline.Progress(OrderHero.Preparing),
                    etaStage = EtaStage.InProgress,
                ),
            ),
        )
    }

    @Test
    fun `recojo con el titular de otro estado no la muestra`() {
        assertNull(pickupSayItOf(ready.copy(headline = OrderHeadline.Progress(OrderHero.OnTheWay))))
    }

    @Test
    fun `recojo entregado o cancelado no la muestra`() {
        assertNull(
            pickupSayItOf(
                ready.copy(
                    phase = OrderPhase.Delivered,
                    headline = OrderHeadline.Progress(OrderHero.PickedUp),
                    etaStage = EtaStage.Finished,
                ),
            ),
        )
        assertNull(
            pickupSayItOf(
                ready.copy(
                    phase = OrderPhase.Cancelled("business_cancelled"),
                    headline = OrderHeadline.Cancelled(CancelCopy.BusinessCancelled),
                    etaStage = EtaStage.Finished,
                ),
            ),
        )
    }

    @Test
    fun `el lector de pantalla deletrea el codigo caracter a caracter`() {
        assertEquals("A B C D 2 3 4 5", spokenCode("ABCD2345"))
    }
}
