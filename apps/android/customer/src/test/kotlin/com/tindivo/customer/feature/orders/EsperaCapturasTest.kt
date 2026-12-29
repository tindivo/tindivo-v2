package com.tindivo.customer.feature.orders

import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.support.CapturaV31
import com.tindivo.customer.support.LETRA_GRANDE
import com.tindivo.customer.support.PerfilCaptura
import com.tindivo.customer.support.QUALIFIERS_ANGOSTO
import com.tindivo.customer.support.QUALIFIERS_TABLET
import com.tindivo.customer.support.QUALIFIERS_TELEFONO
import org.junit.Test
import org.robolectric.annotation.Config
import java.util.UUID

/**
 * La espera con su plazo. El reloj monótono va fijo en [ANCLA] y el plazo se mueve con `remainingSeconds`, así la captura
 * no depende de la hora.
 */
internal abstract class EsperaCapturasDatos(
    perfil: PerfilCaptura,
) : CapturaV31(perfil) {
    private val base =
        OrderDetailUi(
            id = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01"),
            shortId = "ABCD2345",
            businessName = "La Florencia",
            phase = OrderPhase.Active(TrackingStep.Received),
            headline = OrderHeadline.Progress(OrderHero.Received),
            isPickup = false,
            lines = listOf(OrderLineUi(2, "1/4 de pollo a la brasa", null, "S/ 45.00", emptyList())),
            deliveryFee = "S/ 4.00",
            total = "S/ 49.00",
            totalPaid = false,
            cash = null,
            address = "Jr. Lima 214",
            reference = null,
            customerNotes = null,
            driver = null,
            appealViaSupport = false,
            subtotal = "S/ 45.00",
        )

    private fun espera(
        kind: WaitKind,
        total: Int,
        remaining: Long,
        prepaid: Boolean = false,
        proofSent: Boolean = false,
    ) = base.copy(
        waitingForBusiness = kind == WaitKind.Acceptance,
        cancel = if (prepaid) CancelOffer.Prepaid else CancelOffer.PayOnDelivery,
        prepaid = prepaid,
        proofSent = proofSent,
        payMethod = if (prepaid) PayMethod.Prepaid else PayMethod.Cash,
        cash = if (prepaid) null else CashPaymentUi("S/ 50.00", CashChange.Amount("S/ 1.00")),
        currentWait = CurrentWait(kind, total, remaining, ANCLA),
    )

    private val estados: Map<String, OrderDetailUi> =
        mapOf(
            "validacion" to espera(WaitKind.Validation, total = 8, remaining = 480),
            "aceptacion" to espera(WaitKind.Acceptance, total = 8, remaining = 400),
            "aceptacion_yape" to
                espera(WaitKind.Acceptance, total = 8, remaining = 400).copy(payMethod = PayMethod.Yape, cash = null),
            "aceptacion_prepago" to espera(WaitKind.Acceptance, total = 8, remaining = 400, prepaid = true),
            "revision_pago" to
                espera(WaitKind.ProofReview, total = 10, remaining = 580, prepaid = true, proofSent = true),
            "revision_pedido" to espera(WaitKind.ProofReview, total = 10, remaining = 580, prepaid = true),
            "urgente" to espera(WaitKind.Validation, total = 8, remaining = 120),
            "confirmando" to espera(WaitKind.Validation, total = 8, remaining = 0),
        )

    protected fun espera(
        estado: String,
        escalaDeFuente: Float = 1f,
    ) = captura("espera_$estado", escalaDeFuente = escalaDeFuente) {
        OrderDetailScreen(
            state = OrderDetailUiState.Loaded(estados.getValue(estado)),
            onRetry = {},
            onOpenLink = {},
            onBack = {},
            nanoClock = { ANCLA },
        )
    }
}

/** La espera (CA-T2-5): los cuatro `kind`, el último tercio en rojo y «Confirmando…». */
internal abstract class EsperaCapturasBase(
    perfil: PerfilCaptura,
) : EsperaCapturasDatos(perfil) {
    @Test
    fun `CA-T2-5 validacion con cuenta atras`() = espera("validacion")

    @Test
    fun `CA-T2-5 aceptacion con cuenta atras`() = espera("aceptacion")

    @Test
    fun `CA-T2-5 aceptacion con Yape o Plin`() = espera("aceptacion_yape")

    @Test
    fun `CA-T2-5 aceptacion de un prepago sin no pagas nada`() = espera("aceptacion_prepago")

    @Test
    fun `CA-T2-5 revision del pago`() = espera("revision_pago")

    @Test
    fun `CA-T2-5 revision de un prepago sin comprobante habla del pedido`() = espera("revision_pedido")

    @Test
    fun `CA-T2-5 el ultimo tercio en rojo`() = espera("urgente")

    @Test
    fun `CA-T2-5 vencido dice confirmando`() = espera("confirmando")
}

@Config(qualifiers = QUALIFIERS_TELEFONO)
internal class EsperaCapturasTelefonoTest : EsperaCapturasBase(PerfilCaptura.Telefono)

@Config(qualifiers = QUALIFIERS_TABLET)
internal class EsperaCapturasTabletTest : EsperaCapturasBase(PerfilCaptura.Tablet)

/** El teléfono angosto con letra grande: la cuenta y las etapas, sin cortes. */
@Config(qualifiers = QUALIFIERS_ANGOSTO)
internal class EsperaCapturasAngostoTest : EsperaCapturasDatos(PerfilCaptura.Angosto) {
    @Test
    fun `T-06 validacion con letra grande`() = espera("validacion", escalaDeFuente = LETRA_GRANDE)

    @Test
    fun `T-06 aceptacion con letra grande`() = espera("aceptacion", escalaDeFuente = LETRA_GRANDE)
}
