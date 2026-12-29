package com.tindivo.customer.feature.orders

import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseDataDriver
import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseDataTravelMinutes
import com.tindivo.customer.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OrderDetailMappingTest {
    @Test
    fun `CA-TRK-08 el cliente ve el nombre completo del motorizado y nada de contacto aunque llegue un telefono`() {
        val driver = GetCustomerOrder200ResponseDataDriver(name = "Carlos Ramírez", phone = "+51 987-654-321")

        assertEquals(null, detail(status = "preparing", driver = driver).toDetailUi()?.driver)
        for (status in listOf("picked_up", "delivered")) {
            val ui = detail(status = status, driver = driver).toDetailUi()?.driver
            assertEquals("Carlos Ramírez", ui?.name)
        }
        val atDoor =
            detail(status = "picked_up", arrivedAtCustomerAt = "2026-10-26T15:20:00Z", driver = driver).toDetailUi()
        assertTrue(atDoor?.driver?.atDoor == true)
        assertFalse(detail(status = "delivered", driver = driver).toDetailUi()?.driver?.atDoor == true)
    }

    @Test
    fun `en recojo no hay motorizado ni aviso de llegada aunque el servidor mande uno`() {
        val driver = GetCustomerOrder200ResponseDataDriver(name = "Luis Quispe", phone = null)
        val ui =
            detail(
                status = "ready_for_pickup",
                deliveryMethod = "pickup",
                arrivedAtCustomerAt = "2026-10-26T15:20:00Z",
                driver = driver,
            ).toDetailUi()
        assertEquals(null, ui?.driver)
    }

    @Test
    fun `CA-TRK-08 el toString del motorizado y del detalle no lleva su nombre ni su celular`() {
        val driver = GetCustomerOrder200ResponseDataDriver(name = "Luis Quispe", phone = "+51 987-654-321")

        val ui =
            detail(
                status = "picked_up",
                arrivedAtCustomerAt = "2026-10-26T15:20:00Z",
                driver = driver,
            ).toDetailUi()
        val texts = listOf(ui?.driver.toString(), ui.toString())

        for (text in texts) {
            for (marker in listOf("Luis", "Quispe", "987", "654", "321", "wa.me")) {
                assertFalse("«$marker» en $text", text.contains(marker))
            }
        }
    }

    @Test
    fun `CA-TRK-05 el detalle lee la hora de aceptacion y lleva el estimado y el trayecto del servidor`() {
        val ui =
            detail(status = "pending_acceptance", estimatedReadyAt = "2026-10-26T15:30:00Z")
                .copy(
                    pendingAcceptanceAt = "2026-10-26T15:01:00Z",
                    travelMinutes = GetCustomerOrder200ResponseDataTravelMinutes(min = 20, max = 25),
                ).toDetailUi()

        assertEquals(true, ui?.waitingForBusiness)
        assertEquals(java.time.Instant.parse("2026-10-26T15:30:00Z"), ui?.estimatedReadyAt)
        assertEquals(TravelRange(20, 25), ui?.travel)
    }

    @Test
    fun `CA-TRK-05 un servidor que no manda los campos nuevos no rompe el detalle`() {
        val ui = detail(status = "pending_acceptance").toDetailUi()

        assertEquals(null, ui?.currentWait)
        assertEquals(null, ui?.travel)
    }

    @Test
    fun `el titular sigue los textos de la web`() {
        fun hero(
            status: String,
            intent: String = "pending_cash",
            method: String = "delivery",
        ) = detail(status = status, paymentIntent = intent, deliveryMethod = method).toDetailUi()?.headline

        // CUS-CHK-027: en `validando` sin prepago la cajera llama antes de aceptar.
        assertEquals(OrderHeadline.Progress(OrderHero.CallToConfirm), hero("validando"))
        assertEquals(OrderHeadline.Progress(OrderHero.Received), hero("pending_acceptance"))
        assertEquals(OrderHeadline.Progress(OrderHero.AwaitingAvailability), hero("pending_acceptance", "prepaid"))
        assertEquals(OrderHeadline.Progress(OrderHero.PayNow), hero("awaiting_payment", "prepaid"))
        assertEquals(OrderHeadline.Progress(OrderHero.PaymentVerified), hero("confirmed", "prepaid"))
        // CA-T2-6: el restaurante ya aceptó un pedido de pago al recibir: ya no se «está confirmando».
        assertEquals(OrderHeadline.Progress(OrderHero.Accepted), hero("confirmed"))
        assertEquals(OrderHeadline.Progress(OrderHero.Preparing), hero("preparing"))
        assertEquals(OrderHeadline.Progress(OrderHero.OnTheWay), hero("picked_up"))
        assertEquals(OrderHeadline.Progress(OrderHero.ReadyForPickup), hero("ready_for_pickup", method = "pickup"))
        assertEquals(OrderHeadline.Progress(OrderHero.Delivered), hero("delivered"))
        assertEquals(OrderHeadline.Progress(OrderHero.Unknown), hero("en_la_luna"))
    }

    @Test
    fun `CA-TRK-10 el motivo de cancelacion elige el titulo y no_show depende del metodo`() {
        fun copy(
            reason: String?,
            method: String = "delivery",
        ) = detail(status = "cancelled", cancelReason = reason, deliveryMethod = method).toDetailUi()?.headline

        assertEquals(OrderHeadline.Cancelled(CancelCopy.CustomerCancelled), copy("customer_cancelled"))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.PrepayTimeout), copy("prepay_timeout"))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.CouldNotConfirm), copy("validation_timeout"))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.BusinessNoResponse), copy("pending_acceptance_timeout"))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.BusinessCancelled), copy("business_cancelled"))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.AdminCancelled), copy("admin_cancelled"))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.ProofRejected), copy("proof_rejected_final"))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.DeliveryNoShow), copy("no_show"))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.PickupNoShow), copy("no_show", "pickup"))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.Generic), copy(null))
        assertEquals(OrderHeadline.Cancelled(CancelCopy.Generic), copy("motivo_nuevo"))
    }

    @Test
    fun `el pago se ofrece en la app solo en prepago esperando pago y la apelacion va a soporte`() {
        val awaiting = detail(status = "awaiting_payment", paymentIntent = "prepaid").toDetailUi()
        assertTrue(awaiting?.awaitingPrepayment == true)
        assertFalse(awaiting?.appealViaSupport == true)
        assertTrue(
            detail(status = "cancelled", cancelReason = "proof_rejected_final").toDetailUi()?.appealViaSupport == true,
        )
        assertFalse(detail(status = "awaiting_payment").toDetailUi()?.awaitingPrepayment == true)
        assertFalse(detail(status = "awaiting_payment").toDetailUi()?.appealViaSupport == true)
        assertFalse(detail(status = "validando", paymentIntent = "prepaid").toDetailUi()?.awaitingPrepayment == true)
        assertFalse(detail(status = "preparing", paymentIntent = "prepaid").toDetailUi()?.awaitingPrepayment == true)
        assertFalse(detail(status = "preparing", paymentIntent = "prepaid").toDetailUi()?.appealViaSupport == true)
    }

    @Test
    fun `CA-TRK-11 con el prepago ya enviado o verificado la cancelacion no dice sin costo`() {
        fun cancelled(
            reason: String,
            intent: String = "prepaid",
            proofAttempt: Int = 0,
            verifiedAt: String? = null,
        ) = detail(
            status = "cancelled",
            cancelReason = reason,
            paymentIntent = intent,
            proofAttempt = proofAttempt,
            paymentVerifiedAt = verifiedAt,
        ).toDetailUi()?.headline

        val verified = "2026-10-26T15:10:00Z"
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.CustomerCancelled, alreadyPaid = true, mayHavePaid = true),
            cancelled("customer_cancelled", proofAttempt = 1),
        )
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.BusinessCancelled, alreadyPaid = true, mayHavePaid = true),
            cancelled("business_cancelled", verifiedAt = verified),
        )
        // Un comprobante rechazado cuenta: pudo haber pagado, así que tampoco se le dice «sin costo».
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.AdminCancelled, alreadyPaid = true, mayHavePaid = true),
            cancelled("admin_cancelled", proofAttempt = 2),
        )
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.CouldNotConfirm, mayHavePaid = true),
            cancelled("validation_timeout"),
        )
        // Solo el prepago: en efectivo no hay pago adelantado aunque llegue un dato de pago.
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.CustomerCancelled),
            cancelled("customer_cancelled", intent = "pending_cash", proofAttempt = 1),
        )
    }

    @Test
    fun `cada motivo con pago ya enviado elige la frase de coordinar el pago`() {
        assertEquals(
            R.string.order_cancel_customer_paid_body,
            CancelCopy.CustomerCancelled.bodyRes(alreadyPaid = true, mayHavePaid = false),
        )
        assertEquals(
            R.string.order_cancel_unconfirmed_paid_body,
            CancelCopy.CouldNotConfirm.bodyRes(alreadyPaid = true, mayHavePaid = false),
        )
        assertEquals(
            R.string.order_cancel_business_paid_body,
            CancelCopy.BusinessCancelled.bodyRes(alreadyPaid = true, mayHavePaid = false),
        )
        assertEquals(
            R.string.order_cancel_admin_paid_body,
            CancelCopy.AdminCancelled.bodyRes(alreadyPaid = true, mayHavePaid = false),
        )
        assertEquals(
            R.string.order_cancel_customer_body,
            CancelCopy.CustomerCancelled.bodyRes(alreadyPaid = false, mayHavePaid = false),
        )
        assertEquals(
            R.string.order_cancel_prepay_body,
            CancelCopy.PrepayTimeout.bodyRes(alreadyPaid = true, mayHavePaid = true),
        )
        assertEquals(
            R.string.order_cancel_prepay_unreviewed_body,
            CancelCopy.PrepayProofNotReviewed.bodyRes(alreadyPaid = true, mayHavePaid = true),
        )
        assertEquals(
            R.string.order_cancel_no_response_paid_body,
            CancelCopy.BusinessNoResponse.bodyRes(alreadyPaid = true, mayHavePaid = false),
        )
        assertEquals(
            R.string.order_cancel_no_response_body,
            CancelCopy.BusinessNoResponse.bodyRes(alreadyPaid = false, mayHavePaid = false),
        )
    }

    @Test
    fun `el subtotal es el amount del servidor, tal cual`() {
        val order = detail(amount = "45.00", deliveryFee = "3.50", total = "48.50").toDetailUi()
        assertEquals("S/\u00A045.00", order?.subtotal)
        assertEquals("S/\u00A03.50", order?.deliveryFee)
        assertEquals("S/\u00A048.50", order?.total)
    }

    @Test
    fun `un prepago cancelado por el negocio sin pago enviado no afirma nada sobre el cobro`() {
        // awaiting_payment → cancelled por el negocio: la pastilla ya no dice «No se te cobró nada»; el cuerpo tampoco.
        val headline =
            detail(status = "cancelled", cancelReason = "business_cancelled", paymentIntent = "prepaid")
                .toDetailUi()
                ?.headline as OrderHeadline.Cancelled
        assertEquals(CancelCopy.BusinessCancelled, headline.copy)
        assertEquals(false, headline.alreadyPaid)
        assertEquals(true, headline.mayHavePaid)
        assertEquals(false, headline.copy.nothingCharged(headline.mayHavePaid))
        assertEquals(
            R.string.order_cancel_business_prepay_body,
            headline.copy.bodyRes(headline.alreadyPaid, headline.mayHavePaid),
        )
        // Mismo caso en efectivo: sigue diciendo que no se cobró nada (es cierto: no pudo salir dinero).
        assertEquals(
            R.string.order_cancel_business_body,
            CancelCopy.BusinessCancelled.bodyRes(false, mayHavePaid = false),
        )
        // Con la pastilla encima, que ya lo dice, el cuerpo no repite la frase; los que dicen «sin costo» quedan igual.
        assertEquals(
            R.string.order_cancel_business_prepay_body,
            CancelCopy.BusinessCancelled.bodyRes(false, mayHavePaid = false, pill = true),
        )
        assertEquals(
            R.string.order_cancel_customer_body,
            CancelCopy.CustomerCancelled.bodyRes(false, mayHavePaid = false, pill = true),
        )
        // Los otros tres motivos con la misma frase siguen la misma regla; los demás no cambian.
        assertEquals(R.string.order_cancel_customer_prepay_body, CancelCopy.CustomerCancelled.bodyRes(false, true))
        assertEquals(R.string.order_cancel_unconfirmed_prepay_body, CancelCopy.CouldNotConfirm.bodyRes(false, true))
        assertEquals(R.string.order_cancel_no_response_prepay_body, CancelCopy.BusinessNoResponse.bodyRes(false, true))
        assertEquals(R.string.order_cancel_admin_body, CancelCopy.AdminCancelled.bodyRes(false, true))
    }

    @Test
    fun `DA-28 un pago unico con entrega cancelado nunca dice que no se cobro nada`() {
        val verified = "2026-12-20T15:10:00Z"

        // Confirmado por el negocio: ya pagó. Se le pide coordinar la devolución y el total dice «pagado».
        val pagado =
            detail(
                status = "cancelled",
                cancelReason = "business_cancelled",
                paymentIntent = "pending_yape",
                paymentVerifiedAt = verified,
            ).toDetailUi()
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.BusinessCancelled, alreadyPaid = true, mayHavePaid = true),
            pagado?.headline,
        )
        assertEquals(true, pagado?.totalPaid)
        val h = pagado?.headline as OrderHeadline.Cancelled
        assertEquals(false, h.copy.nothingCharged(h.mayHavePaid))
        assertEquals(R.string.order_cancel_business_paid_body, h.copy.bodyRes(h.alreadyPaid, h.mayHavePaid))

        // Captura enviada sin revisar: pudo haber pagado.
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.BusinessCancelled, alreadyPaid = true, mayHavePaid = true),
            detail(
                status = "cancelled",
                cancelReason = "business_cancelled",
                paymentIntent = "pending_yape",
                proofAttempt = 1,
            ).toDetailUi()?.headline,
        )

        // Sin captura ni confirmación: el Yape va directo al negocio y Tindivo no lo ve; no se afirma nada.
        val sinDatos =
            detail(status = "cancelled", cancelReason = "business_cancelled", paymentIntent = "pending_yape")
                .toDetailUi()
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.BusinessCancelled, alreadyPaid = false, mayHavePaid = true),
            sinDatos?.headline,
        )
        assertEquals(false, sinDatos?.totalPaid)
    }

    @Test
    fun `prepay_timeout elige el texto segun el estado del comprobante`() {
        fun copy(
            proofStatus: String?,
            proofAttempt: Int,
        ) = detail(
            status = "cancelled",
            cancelReason = "prepay_timeout",
            paymentIntent = "prepaid",
            proofAttempt = proofAttempt,
            paymentProofStatus = proofStatus,
        ).toDetailUi()?.headline as OrderHeadline.Cancelled

        assertEquals(CancelCopy.PrepayProofNotReviewed, copy("pending", 1).copy)
        assertEquals(CancelCopy.PrepayProofRejected, copy("rejected", 1).copy)
        assertEquals(CancelCopy.PrepayProofRejected, copy("rejected", 2).copy)
        assertEquals(CancelCopy.PrepayProofNotReviewed, copy("verified", 1).copy)
        assertEquals(CancelCopy.PrepayTimeout, copy(null, 0).copy)
        // Valor que esta versión no conoce: se trata como null, sin romper.
        assertEquals(CancelCopy.PrepayTimeout, copy("en_disputa", 0).copy)
        assertEquals(CancelCopy.PrepayProofNotReviewed, copy("en_disputa", 1).copy)
        assertTrue(copy("rejected", 1).alreadyPaid)
        assertEquals(R.string.order_cancel_prepay_rejected_title, CancelCopy.PrepayProofRejected.titleRes())
        assertEquals(
            R.string.order_cancel_prepay_rejected_body,
            CancelCopy.PrepayProofRejected.bodyRes(alreadyPaid = true, mayHavePaid = true),
        )
    }

    @Test
    fun `prepay_timeout distingue si el cliente envio comprobante y pending_acceptance_timeout es del negocio`() {
        fun cancelled(
            reason: String,
            proofAttempt: Int,
            intent: String = "prepaid",
        ) = detail(status = "cancelled", cancelReason = reason, paymentIntent = intent, proofAttempt = proofAttempt)
            .toDetailUi()
            ?.headline

        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.PrepayTimeout, mayHavePaid = true),
            cancelled("prepay_timeout", proofAttempt = 0),
        )
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.PrepayProofNotReviewed, alreadyPaid = true, mayHavePaid = true),
            cancelled("prepay_timeout", proofAttempt = 1),
        )
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.BusinessNoResponse, alreadyPaid = true, mayHavePaid = true),
            cancelled("pending_acceptance_timeout", proofAttempt = 1),
        )
        assertEquals(
            OrderHeadline.Cancelled(CancelCopy.BusinessNoResponse),
            cancelled("pending_acceptance_timeout", proofAttempt = 0, intent = "pending_cash"),
        )
    }
}
