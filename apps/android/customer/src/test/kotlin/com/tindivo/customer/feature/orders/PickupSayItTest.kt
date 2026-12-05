package com.tindivo.customer.feature.orders

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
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
    fun `recojo listo muestra el numero y el nombre`() {
        val card = requireNotNull(pickupSayItOf(ready, "María Quispe"))
        assertEquals("ABCD2345", card.shortId)
        assertEquals("María Quispe", card.name)
    }

    @Test
    fun `sin nombre queda solo el numero`() {
        assertNull(pickupSayItOf(ready, null)?.name)
        assertNotNull(pickupSayItOf(ready, null))
        assertNull(pickupSayItOf(ready, "   ")?.name)
        assertNotNull(pickupSayItOf(ready, "   "))
    }

    @Test
    fun `el nombre se recorta`() {
        assertEquals("Ana", pickupSayItOf(ready, "  Ana ")?.name)
    }

    @Test
    fun `un pedido de delivery nunca la muestra`() {
        assertNull(pickupSayItOf(ready.copy(isPickup = false), "Ana"))
        assertNull(
            pickupSayItOf(
                ready.copy(isPickup = false, headline = OrderHeadline.Progress(OrderHero.OnTheWay)),
                "Ana",
            ),
        )
    }

    @Test
    fun `recojo en otro estado no la muestra`() {
        assertNull(pickupSayItOf(ready.copy(etaStage = EtaStage.InProgress), "Ana"))
        assertNull(
            pickupSayItOf(
                ready.copy(
                    phase = OrderPhase.Active(TrackingStep.Preparing),
                    headline = OrderHeadline.Progress(OrderHero.Preparing),
                    etaStage = EtaStage.InProgress,
                ),
                "Ana",
            ),
        )
    }

    @Test
    fun `recojo con el titular de otro estado no la muestra`() {
        assertNull(pickupSayItOf(ready.copy(headline = OrderHeadline.Progress(OrderHero.OnTheWay)), "Ana"))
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
                "Ana",
            ),
        )
        assertNull(
            pickupSayItOf(
                ready.copy(
                    phase = OrderPhase.Cancelled("business_cancelled"),
                    headline = OrderHeadline.Cancelled(CancelCopy.BusinessCancelled),
                    etaStage = EtaStage.Finished,
                ),
                "Ana",
            ),
        )
    }

    @Test
    fun `el lector de pantalla deletrea el codigo caracter a caracter`() {
        assertEquals("T D V, A B C D 2 3 4 5", spokenCode("ABCD2345"))
    }
}
