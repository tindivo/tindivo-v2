package com.tindivo.customer.feature.orders

import androidx.compose.runtime.Composable
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import com.tindivo.core.network.AppError
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.support.CapturaV31
import com.tindivo.customer.support.LETRA_GRANDE
import com.tindivo.customer.support.PerfilCaptura
import com.tindivo.customer.support.QUALIFIERS_ANGOSTO
import com.tindivo.customer.support.QUALIFIERS_TABLET
import com.tindivo.customer.support.QUALIFIERS_TELEFONO
import org.junit.Test
import org.robolectric.annotation.Config
import java.io.IOException
import java.util.UUID

/** El reloj monótono fijo de las capturas: el plazo no avanza y la imagen no depende de la hora. */
internal const val ANCLA = 1_000_000_000L

/**
 * Seguimiento (tableros 6a–6g): los seis estados con ilustración y el cancelado (SEG-01, SEG-02, SEG-03, SEG-05). Sin
 * relojes: `pendingAcceptanceAt`, `estimatedReadyAt` y el plazo van en `null`, así la captura no depende de la hora.
 */
internal abstract class SeguimientoCapturasDatos(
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
            lines =
                listOf(
                    OrderLineUi(
                        quantity = 2,
                        name = "1/4 de pollo a la brasa",
                        note = "Sin ají, por favor",
                        lineTotal = "S/ 45.00",
                        options = listOf(OrderOptionUi("Guarnición", "Arroz chaufa", "+S/\u00A03.00")),
                    ),
                    OrderLineUi(
                        quantity = 1,
                        name = "Chicha morada 1 L",
                        note = null,
                        lineTotal = "S/ 8.50",
                        options = emptyList(),
                    ),
                ),
            deliveryFee = "S/ 4.00",
            total = "S/ 57.50",
            totalPaid = false,
            cash = CashPaymentUi("S/ 100.00", CashChange.Amount("S/ 42.50")),
            address = "Jr. Lima 214",
            reference = "Puerta verde, frente a la plaza",
            customerNotes = null,
            driver = null,
            appealViaSupport = false,
            payMethod = PayMethod.Cash,
            subtotal = "S/ 53.50",
        )

    private val estados: Map<String, OrderDetailUi> =
        mapOf(
            "esperando" to
                base.copy(
                    waitingForBusiness = true,
                    cancel = CancelOffer.PayOnDelivery,
                    currentWait =
                        CurrentWait(
                            WaitKind.Acceptance,
                            totalMinutes = 8,
                            remainingSeconds = 480,
                            anchorNanos = ANCLA,
                        ),
                ),
            "preparando" to
                base.copy(
                    phase = OrderPhase.Active(TrackingStep.Preparing),
                    headline = OrderHeadline.Progress(OrderHero.Preparing),
                ),
            "recojo_listo" to
                base.copy(
                    // `ready_for_pickup` es el tercer paso («Listo»), como lo mapea `OrderDisplay`.
                    phase = OrderPhase.Active(TrackingStep.OnTheWay),
                    headline = OrderHeadline.Progress(OrderHero.ReadyForPickup),
                    isPickup = true,
                    deliveryFee = "S/ 0.00",
                    total = "S/ 53.50",
                    totalPaid = true,
                    cash = null,
                    payMethod = PayMethod.Prepaid,
                    address = null,
                    reference = null,
                    etaStage = EtaStage.ReadyForPickup,
                ),
            "en_camino" to
                base.copy(
                    phase = OrderPhase.Active(TrackingStep.OnTheWay),
                    headline = OrderHeadline.Progress(OrderHero.OnTheWay),
                    driver = DriverUi(name = "Luis Quispe", atDoor = false),
                    customerNotes = "Toca el timbre dos veces",
                ),
            "llego" to
                base.copy(
                    phase = OrderPhase.Active(TrackingStep.OnTheWay),
                    headline = OrderHeadline.Progress(OrderHero.OnTheWay),
                    driver = DriverUi(name = "Luis Quispe", atDoor = true),
                ),
            "entregado" to
                base.copy(
                    phase = OrderPhase.Delivered,
                    headline = OrderHeadline.Progress(OrderHero.Delivered),
                    driver = DriverUi(name = "Luis Quispe", atDoor = false),
                    etaStage = EtaStage.Finished,
                ),
            "recojo_entregado" to
                base.copy(
                    phase = OrderPhase.Delivered,
                    headline = OrderHeadline.Progress(OrderHero.PickedUp),
                    isPickup = true,
                    deliveryFee = "S/ 0.00",
                    total = "S/ 53.50",
                    totalPaid = true,
                    cash = null,
                    payMethod = PayMethod.Prepaid,
                    address = null,
                    reference = null,
                    etaStage = EtaStage.Finished,
                ),
            "comprobante_rechazado" to
                base.copy(
                    phase = OrderPhase.Cancelled("proof_rejected_final"),
                    headline =
                        OrderHeadline.Cancelled(
                            CancelCopy.ProofRejected,
                            alreadyPaid = true,
                            mayHavePaid = true,
                        ),
                    appealViaSupport = true,
                    etaStage = EtaStage.Finished,
                ),
            "cancelado" to
                base.copy(
                    phase = OrderPhase.Cancelled("business_cancelled"),
                    headline = OrderHeadline.Cancelled(CancelCopy.BusinessCancelled),
                    etaStage = EtaStage.Finished,
                ),
        )

    protected fun seguimiento(
        estado: String,
        escalaDeFuente: Float = 1f,
        onRate: (() -> Unit)? = null,
    ) = captura("seguimiento_$estado", escalaDeFuente = escalaDeFuente) { Pantalla(estado, onRate) }

    /** El resumen: el final de la misma pantalla, con el local y el código arriba. */
    protected fun resumen(
        estado: String,
        escalaDeFuente: Float = 1f,
    ) = captura(
        "resumen_$estado",
        escalaDeFuente = escalaDeFuente,
        antes = { onNodeWithText("Ayuda con este pedido").performScrollTo() },
    ) { Pantalla(estado) }

    /** Lo que no es un pedido: cargando, sin conexión y un pedido ajeno. */
    protected fun sinPedido(
        nombre: String,
        state: OrderDetailUiState,
    ) = captura("seguimiento_$nombre") {
        OrderDetailScreen(state = state, onRetry = {}, onOpenLink = {}, onBack = {})
    }

    @Composable
    private fun Pantalla(
        estado: String,
        onRate: (() -> Unit)? = null,
    ) {
        OrderDetailScreen(
            state = OrderDetailUiState.Loaded(estados.getValue(estado)),
            canRate = { onRate != null },
            onRate = onRate ?: {},
            onRetry = {},
            onOpenLink = {},
            onBack = {},
            nanoClock = { ANCLA },
        )
    }
}

/** Las pantallas del seguimiento, a los dos anchos de siempre. */
internal abstract class SeguimientoCapturasBase(
    perfil: PerfilCaptura,
) : SeguimientoCapturasDatos(perfil) {
    @Test
    fun `resumen de un pedido en efectivo`() = resumen("en_camino")

    @Test
    fun `resumen de un recojo pagado`() = resumen("recojo_listo")

    @Test
    fun `SEG-02 comprobante rechazado del todo`() = seguimiento("comprobante_rechazado")

    @Test
    fun `cargando el pedido`() = sinPedido("cargando", OrderDetailUiState.Loading)

    @Test
    fun `no se pudo cargar el pedido`() =
        sinPedido("sin_conexion", OrderDetailUiState.Failed(AppError.Network(IOException("sin red"))))

    @Test
    fun `el pedido no es de esta cuenta`() = sinPedido("ajeno", OrderDetailUiState.NotFound)

    @Test
    fun `SEG-01 esperando que el negocio acepte`() = seguimiento("esperando")

    @Test
    fun `SEG-01 preparando`() = seguimiento("preparando")

    @Test
    fun `SEG-03 recojo listo para recoger`() = seguimiento("recojo_listo")

    @Test
    fun `SEG-03 recojo entregado`() = seguimiento("recojo_entregado")

    @Test
    fun `SEG-01 en camino`() = seguimiento("en_camino")

    @Test
    fun `SEG-05 el motorizado llego`() = seguimiento("llego")

    @Test
    fun `SEG-01 entregado`() = seguimiento("entregado", onRate = {})

    @Test
    fun `SEG-02 cancelado por el negocio`() = seguimiento("cancelado")
}

@Config(qualifiers = QUALIFIERS_TELEFONO)
internal class SeguimientoCapturasTelefonoTest : SeguimientoCapturasBase(PerfilCaptura.Telefono) {
    @Test
    fun `T-06 seguimiento con letra grande`() = seguimiento("en_camino", escalaDeFuente = LETRA_GRANDE)

    @Test
    fun `T-06 resumen con letra grande`() = resumen("llego", escalaDeFuente = LETRA_GRANDE)

    @Test
    fun `T-06 espera con letra grande`() = seguimiento("esperando", escalaDeFuente = LETRA_GRANDE)
}

@Config(qualifiers = QUALIFIERS_TABLET)
internal class SeguimientoCapturasTabletTest : SeguimientoCapturasBase(PerfilCaptura.Tablet)

/** El teléfono angosto con letra grande: «Preparando» entero en su etapa. */
@Config(qualifiers = QUALIFIERS_ANGOSTO)
internal class SeguimientoCapturasAngostoTest : SeguimientoCapturasDatos(PerfilCaptura.Angosto) {
    @Test
    fun `T-06 preparando con letra grande`() = seguimiento("preparando", escalaDeFuente = LETRA_GRANDE)
}
