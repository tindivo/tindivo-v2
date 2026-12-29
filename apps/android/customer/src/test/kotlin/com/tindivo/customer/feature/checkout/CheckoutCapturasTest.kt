package com.tindivo.customer.feature.checkout

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.hasScrollToKeyAction
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToKey
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.support.CapturaV31
import com.tindivo.customer.support.LETRA_GRANDE
import com.tindivo.customer.support.PerfilCaptura
import com.tindivo.customer.support.QUALIFIERS_TABLET
import com.tindivo.customer.support.QUALIFIERS_TELEFONO
import org.junit.Test
import org.robolectric.annotation.Config
import java.math.BigDecimal

/**
 * Checkout (tableros «Checkout», «Checkout-confiable» y «Checkout-adelantado»): delivery con pago al recibir, recojo,
 * efectivo con vuelto y pago adelantado (CHK-01, CHK-07, CHK-08, CHK-09, CHK-14). Los dos últimos se capturan con el
 * bloque «¿Cómo pagas?» arriba, que es lo que cambia.
 */
abstract class CheckoutCapturasDatos(
    perfil: PerfilCaptura,
) : CapturaV31(perfil) {
    protected val casa =
        AddressUi(
            id = "a",
            label = "Casa",
            line = "Jr. Lima 214",
            reference = "Puerta verde, frente a la plaza",
            lat = BigDecimal("-9.1234567"),
            lng = BigDecimal("-78.1234567"),
            confirmedAt = "2026-11-01T15:00:00Z",
            accuracyM = null,
            isDefault = true,
        )

    protected fun cotizacion(
        envio: String,
        total: String,
        opciones: List<PayOption>,
    ) = QuoteView(
        subtotal = BigDecimal("53.50"),
        deliveryFee = BigDecimal(envio),
        nominalDeliveryFee = BigDecimal(envio),
        freeDelivery = false,
        freeReason = null,
        far = false,
        total = BigDecimal(total),
        prepayThreshold = BigDecimal("80.00"),
        options = opciones,
        cash = CashRules(BigDecimal("100.00"), BigDecimal("50.00"), BigDecimal("0.50")),
        lineTotals = listOf(BigDecimal("45.00"), BigDecimal("8.50")),
    )

    // Cliente confiable: lo que manda el servidor es efectivo y Yape o Plin al recibir (CA-CHK-09).
    private val confiable =
        listOf(
            PayOption(PayMethod.Cash, available = true, unavailableReason = null),
            PayOption(PayMethod.Yape, available = true, unavailableReason = null),
        )

    // Cliente nuevo: las tres a la vez; la fila digital muestra Prepaid solo si es lo elegido.
    protected val todas = confiable + PayOption(PayMethod.Prepaid, available = true, unavailableReason = null)

    // No confiable (CA-CHK-P2): el efectivo y Yape quedan apagados con su motivo y solo queda pagar por adelantado.
    protected val soloAdelantado =
        listOf(
            PayOption(PayMethod.Cash, available = false, unavailableReason = "prepay_required"),
            PayOption(PayMethod.Yape, available = false, unavailableReason = "prepay_required"),
            PayOption(PayMethod.Prepaid, available = true, unavailableReason = null),
        )

    protected val delivery =
        CheckoutUiState(
            phase = CheckoutPhase.Form,
            businessName = "La Florencia",
            etaMin = 25,
            etaMax = 35,
            acceptsPickup = true,
            addresses = listOf(casa),
            selectedAddressId = "a",
            name = "María Quispe",
            phone = "987654321",
            phoneVerified = true,
            lines =
                listOf(
                    BagLineUi(
                        "1/4 de pollo a la brasa",
                        2,
                        listOf("Arroz chaufa", "Huevo frito"),
                        "Sin ají, por favor",
                    ),
                    BagLineUi("Chicha morada 1 L", 1, emptyList(), null),
                ),
            pay = PayMethod.Yape,
            quote = cotizacion(envio = "4.00", total = "57.50", opciones = confiable),
            quoteStatus = QuoteStatus.Ready,
            previousPurchase = true,
        )

    /** Sin compra previa: de la ubicación depende que pueda pagar al recibir. */
    protected val clienteNuevo =
        delivery.copy(
            quote = cotizacion(envio = "4.00", total = "57.50", opciones = todas),
            previousPurchase = false,
        )

    /** No se pudo leer si es de confianza: se le pide la ubicación y antes se le explica para qué. */
    protected val enDuda = delivery.copy(previousPurchase = false)

    protected val recojo =
        delivery.copy(
            method = DeliveryChoice.Pickup,
            pay = PayMethod.Prepaid,
            quote =
                cotizacion(
                    envio = "0.00",
                    total = "53.50",
                    opciones = listOf(PayOption(PayMethod.Prepaid, available = true, unavailableReason = null)),
                ),
        )

    private val sinAcciones =
        CheckoutActions(onBack = {}, onOrderOpened = {
            _,
            _,
            ->
        }, onOpenOrders = {}, onSignIn = {}, onSeeBusinesses = {})

    private val sinFormulario =
        CheckoutFormActions(
            onSetMethod = {},
            onSelectAddress = {},
            onName = {},
            onNote = {},
            onSelectPay = {},
            onSelectCash = {},
            onRetryQuote = {},
            onRetryLoad = {},
            onConfirm = {},
            onOrdersOpened = {},
            onAcknowledge = {},
            sheets = CheckoutSheetActions({}, {}, {}, {}, {}, {}, onProfileCompleted = {}),
        )

    protected val alPago: ComposeContentTestRule.() -> Unit = {
        onNode(hasScrollToKeyAction()).performScrollToKey("payment")
    }

    protected fun checkout(
        nombre: String,
        estado: CheckoutUiState,
        escalaDeFuente: Float = 1f,
        conVentanas: Boolean = false,
        antes: ComposeContentTestRule.() -> Unit = {},
    ) = captura("checkout_$nombre", escalaDeFuente = escalaDeFuente, conVentanas = conVentanas, antes = antes) {
        CompositionLocalProvider(
            LocalSupportNumber provides "51900000000",
            LocalAccountName provides "María Quispe",
        ) {
            CheckoutScreen(state = estado, actions = sinAcciones, form = sinFormulario, sessionSignedIn = { true })
        }
    }
}

/** Los estados del checkout que se capturan en teléfono y en tablet. */
abstract class CheckoutCapturasBase(
    perfil: PerfilCaptura,
) : CheckoutCapturasDatos(perfil) {
    @Test
    fun `CHK-01 delivery con Yape o Plin al recibir`() = checkout("delivery", delivery)

    @Test
    fun `CA-CHK-16 en duda, la explicacion de la ubicacion junto al boton`() = checkout("ubicacion_en_duda", enDuda)

    @Test
    fun `CHK-07 recojo ahora, solo adelantado`() = checkout("recojo", recojo)

    @Test
    fun `CHK-08 efectivo con vuelto`() =
        checkout(
            "efectivo_vuelto",
            delivery.copy(pay = PayMethod.Cash, cash = CashChoice.Bill(BigDecimal("100.00"))),
            antes = alPago,
        )

    @Test
    fun `CHK-P2 no confiable, solo por adelantado`() =
        checkout(
            "no_confiable",
            delivery.copy(
                pay = PayMethod.Prepaid,
                quote = cotizacion(envio = "4.00", total = "57.50", opciones = soloAdelantado),
            ),
            antes = alPago,
        )

    @Test
    fun `CA-CHK-11 bloqueado por un caso de pago`() =
        checkout("bloqueo_pago", delivery.copy(phase = CheckoutPhase.Blocked, blockedShortId = "AB2CD3EF"))

    @Test
    fun `CHK-14 pago adelantado`() =
        checkout(
            "adelantado",
            delivery.copy(
                pay = PayMethod.Prepaid,
                quote = cotizacion(envio = "4.00", total = "57.50", opciones = todas),
            ),
            antes = alPago,
        )
}

@Config(qualifiers = QUALIFIERS_TELEFONO)
class CheckoutCapturasTelefonoTest : CheckoutCapturasBase(PerfilCaptura.Telefono) {
    @Test
    fun `T-06 checkout con letra grande`() = checkout("delivery", delivery, escalaDeFuente = LETRA_GRANDE)

    @Test
    fun `resumen con el detalle abierto`() =
        checkout("detalle_abierto", delivery, antes = { onNodeWithText("Tu pedido").performClick() })

    @Test
    fun `importes con el envio gratis`() =
        checkout(
            "envio_gratis",
            delivery.copy(
                quote =
                    cotizacion(envio = "0.00", total = "53.50", opciones = delivery.quote?.options.orEmpty())
                        .copy(nominalDeliveryFee = BigDecimal("4.00"), freeDelivery = true, freeReason = "launch"),
            ),
            antes = { onNode(hasScrollToKeyAction()).performScrollToKey("totals") },
        )

    @Test
    fun `sin direccion ni celular`() =
        checkout(
            "faltan_datos",
            delivery.copy(addresses = emptyList(), selectedAddressId = null, phone = null, phoneVerified = false),
        )

    @Test
    fun `direccion incompleta y aviso de que algo se agoto`() =
        checkout(
            "agotado",
            delivery.copy(
                addresses = listOf(casa.copy(line = null, reference = "")),
                message = CheckoutMessage.ItemUnavailable,
            ),
        )

    @Test
    fun `hoja para elegir direccion`() =
        checkout(
            "hoja_direcciones",
            delivery.copy(
                addresses =
                    listOf(casa, casa.copy(id = "b", label = "Trabajo", line = "Av. Grau 310", isDefault = false)),
                sheet = CheckoutSheet.ChooseAddress,
            ),
            conVentanas = true,
        )

    @Test
    fun `cargando el checkout`() = checkout("cargando", delivery.copy(phase = CheckoutPhase.Loading))

    @Test
    fun `no se pudo cargar el checkout`() = checkout("sin_conexion", delivery.copy(phase = CheckoutPhase.LoadFailed))

    @Test
    fun `no consta si el pedido anterior llego`() =
        checkout("pedido_anterior_en_duda", delivery.copy(phase = CheckoutPhase.Reconcile))
}

/** El teléfono angosto: qué se ve de «¿Cómo pagas?» sin bajar y el detalle de la ubicación en la sección de pago. */
@Config(qualifiers = "w360dp-h800dp-xhdpi")
class CheckoutAngostoCapturasTest : CheckoutCapturasDatos(PerfilCaptura.Angosto) {
    private val efectivoPropuesto = delivery.copy(pay = PayMethod.Cash, cash = CashChoice.None)

    @Test
    fun `CA-CHK-14 al abrir, con el metodo del ultimo pedido`() = checkout("delivery", delivery)

    @Test
    fun `T-06 al abrir, con letra grande`() = checkout("delivery", delivery, escalaDeFuente = LETRA_GRANDE)

    @Test
    fun `T-06 la seccion de pago con letra grande`() =
        checkout("pago", delivery, escalaDeFuente = LETRA_GRANDE, antes = alPago)

    @Test
    fun `CA-CHK-16 cliente nuevo, con la linea de la ubicacion y letra grande`() =
        checkout("cliente_nuevo", clienteNuevo, escalaDeFuente = LETRA_GRANDE)

    @Test
    fun `CA-CHK-16 cliente nuevo, el detalle en la seccion de pago`() =
        checkout("cliente_nuevo_pago", clienteNuevo, escalaDeFuente = LETRA_GRANDE, antes = alPago)

    @Test
    fun `CA-CHK-16 en duda, en un celular angosto`() = checkout("ubicacion_en_duda", enDuda)

    @Test
    fun `CA-CHK-16 en duda, con letra grande`() = checkout("ubicacion_en_duda", enDuda, escalaDeFuente = LETRA_GRANDE)

    @Test
    fun `CA-CHK-15 el pedido anterior si llego`() =
        checkout(
            "pedido_anterior_llego",
            delivery.copy(phase = CheckoutPhase.Reconcile, earlierOrderArrived = true),
            escalaDeFuente = LETRA_GRANDE,
        )

    @Test
    fun `CA-CHK-14 efectivo propuesto, sin ningun monto elegido`() =
        checkout("efectivo_propuesto", efectivoPropuesto, antes = alPago)
}

@Config(qualifiers = QUALIFIERS_TABLET)
class CheckoutCapturasTabletTest : CheckoutCapturasBase(PerfilCaptura.Tablet)
