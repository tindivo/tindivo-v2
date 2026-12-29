package com.tindivo.customer.feature.orders

import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.support.CapturaV31
import com.tindivo.customer.support.PerfilCaptura
import com.tindivo.customer.support.QUALIFIERS_TABLET
import com.tindivo.customer.support.QUALIFIERS_TELEFONO
import org.junit.Test
import org.robolectric.annotation.Config
import java.util.UUID

/**
 * Seguimiento con la tarjeta de pago opcional (tablero «Pago»): el cliente confiable que paga con Yape o Plin al
 * motorizado ve la cuenta, el selector de captura y «Pagaré al motorizado al llegar» (CUS-PAY-014), y, con la captura
 * elegida, el aviso de quién la verá (CUS-PAY-015).
 */
internal abstract class PagoCapturasBase(
    perfil: PerfilCaptura,
) : CapturaV31(perfil) {
    private val pedido =
        OrderDetailUi(
            id = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01"),
            shortId = "ABCD2345",
            businessName = "La Florencia",
            phase = OrderPhase.Active(TrackingStep.Preparing),
            headline = OrderHeadline.Progress(OrderHero.Preparing),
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
            cash = null,
            address = "Jr. Lima 214",
            reference = "Puerta verde, frente a la plaza",
            customerNotes = null,
            driver = null,
            appealViaSupport = false,
            offersOptionalProof = true,
            payMethod = PayMethod.Yape,
            subtotal = "S/ 53.50",
        )

    private val detalles =
        PrepayDetails(
            businessName = "La Florencia",
            payee = PrepayPayee(PayWallet.Yape, "987654321", "Rosa P.", null),
            lastTry = false,
            optional = true,
            canUpload = true,
        )

    private val alPago: ComposeContentTestRule.() -> Unit = {
        onNodeWithText("Pagaré al motorizado al llegar").performScrollTo()
    }

    protected fun pago(
        nombre: String,
        foto: String?,
    ) = captura("seguimiento_$nombre", antes = alPago) {
        OrderDetailScreen(
            state = OrderDetailUiState.Loaded(pedido),
            onRetry = {},
            onOpenLink = {},
            onBack = {},
            prepay = PrepayUiState(info = PrepayInfoState.Ready(detalles), photo = foto),
        )
    }

    /** La captura opcional, cuando el servidor deja de ofrecer el pago. */
    protected fun retirada(
        nombre: String,
        estado: PrepayUiState,
        hasta: String,
    ) = captura("seguimiento_$nombre", antes = { onNodeWithText(hasta).performScrollTo() }) {
        OrderDetailScreen(
            state = OrderDetailUiState.Loaded(pedido),
            onRetry = {},
            onOpenLink = {},
            onBack = {},
            prepay = estado,
        )
    }

    /** El prepago normal cuando no se manda transferir (C1D-001, C1D-003 y C1D-005). */
    protected fun prepago(
        nombre: String,
        estado: PrepayUiState,
        hasta: String,
    ) = captura("seguimiento_$nombre", antes = { onNodeWithText(hasta).performScrollTo() }) {
        OrderDetailScreen(
            state =
                OrderDetailUiState.Loaded(
                    pedido.copy(
                        headline = OrderHeadline.Progress(OrderHero.PayNow),
                        offersOptionalProof = false,
                        awaitingPrepayment = true,
                        payMethod = PayMethod.Prepaid,
                    ),
                ),
            onRetry = {},
            onOpenLink = {},
            onBack = {},
            prepay = estado,
        )
    }

    private val normal = PrepayInfoState.Ready(detalles.copy(optional = false))

    @Test
    fun `C1D-001 prepago sin saber el plazo`() =
        prepago("prepago_sin_plazo", PrepayUiState(info = normal), hasta = "Escríbenos por WhatsApp")

    @Test
    fun `C1D-003 prepago con la captura incierta`() =
        prepago(
            "prepago_captura_incierta",
            PrepayUiState(
                info = normal,
                countdown = PrepayCountdown.Remaining(8),
                photo = "content://captura/1",
                send = SendState.Failed(SendProblem.Offline),
                proofUncertain = true,
            ),
            hasta = "Escríbenos por WhatsApp",
        )

    @Test
    fun `C1D-005 prepago sin saber si ya se envio una captura`() =
        prepago(
            "prepago_sin_registro",
            PrepayUiState(info = normal, countdown = PrepayCountdown.Remaining(8), recordUnknown = true),
            hasta = "Escríbenos por WhatsApp",
        )

    @Test
    fun `prepago con la captura subiendo`() =
        prepago(
            "prepago_captura_subiendo",
            PrepayUiState(
                info = normal,
                countdown = PrepayCountdown.Remaining(8),
                photo = "content://captura/1",
                send = SendState.Sending,
                recordUnknown = true,
                tried = true,
            ),
            hasta = "Subiendo…",
        )

    @Test
    fun `prepago con la captura que no se pudo enviar`() =
        prepago(
            "prepago_captura_fallo",
            PrepayUiState(
                info = normal,
                countdown = PrepayCountdown.Remaining(8),
                photo = "content://captura/1",
                send = SendState.Failed(SendProblem.Offline),
                recordUnknown = true,
                tried = true,
            ),
            hasta = "Reintentar",
        )

    @Test
    fun `pago opcional retirado con una captura que no llego`() =
        retirada(
            "pago_opcional_retirado",
            PrepayUiState(
                info = PrepayInfoState.NotAwaiting,
                recordUnknown = true,
                tried = true,
            ),
            hasta = "Escríbenos por WhatsApp",
        )

    @Test
    fun `C1P-R1-001 pago opcional sin saber si el negocio puede confirmarlo`() =
        retirada(
            "pago_opcional_sin_cuenta",
            PrepayUiState(info = PrepayInfoState.Ready(detalles.copy(payee = null, canUpload = false))),
            hasta = "Si ya pagaste, escríbenos",
        )

    @Test
    fun `pago opcional con la captura elegida cuando desaparece la cuenta`() =
        retirada(
            "pago_opcional_sin_cuenta_con_captura",
            PrepayUiState(
                info = PrepayInfoState.Ready(detalles.copy(payee = null, canUpload = false)),
                photo = "content://captura/1",
            ),
            hasta = "Escríbenos por WhatsApp",
        )

    @Test
    fun `pago opcional con los intentos agotados`() =
        retirada(
            "pago_opcional_agotado",
            PrepayUiState(info = PrepayInfoState.Ready(detalles.copy(canUpload = false, outOfTries = true))),
            hasta = "Si ya pagaste, escríbenos",
        )

    @Test
    fun `prepago sin cuenta publicada`() =
        prepago(
            "prepago_sin_cuenta",
            PrepayUiState(
                info = PrepayInfoState.Ready(detalles.copy(optional = false, payee = null)),
                countdown = PrepayCountdown.Remaining(12),
            ),
            hasta = "Si ya pagaste, escríbenos",
        )

    /** Lo primero que se ve tras crearlo, sin desplazar: el aviso va en su sitio y el pago sigue debajo. */
    @Test
    fun `C1C-002 pedido recien creado que nacio con otro total`() =
        captura("seguimiento_total_distinto") {
            OrderDetailScreen(
                state =
                    OrderDetailUiState.Loaded(
                        pedido.copy(
                            phase = OrderPhase.Active(TrackingStep.Received),
                            headline = OrderHeadline.Progress(OrderHero.PayNow),
                            offersOptionalProof = false,
                            awaitingPrepayment = true,
                            payMethod = PayMethod.Prepaid,
                        ),
                    ),
                onRetry = {},
                onOpenLink = {},
                onBack = {},
                prepay = PrepayUiState(info = normal, countdown = PrepayCountdown.Remaining(12)),
                totalChanged = true,
            )
        }

    /** Lo que se ve al tocarle pagar: el plazo arriba, el monto, el número y el QR. */
    @Test
    fun `prepago con todo para pagar`() =
        prepago(
            "prepago_listo",
            PrepayUiState(
                info =
                    PrepayInfoState.Ready(
                        detalles.copy(
                            optional = false,
                            payee = PrepayPayee(PayWallet.Yape, "987654321", "Rosa P.", "https://ejemplo.test/qr.png"),
                        ),
                    ),
                countdown = PrepayCountdown.Remaining(12),
            ),
            hasta = "Enviar comprobante",
        )

    @Test
    fun `prepago vencido`() =
        prepago(
            "prepago_vencido",
            PrepayUiState(info = normal, countdown = PrepayCountdown.Expired),
            hasta = "Si ya pagaste, escríbenos",
        )

    @Test
    fun `PAY-P3 pago opcional con Yape o Plin`() = pago("pago_opcional", foto = null)

    @Test
    fun `PAY-P8 captura elegida con el aviso de privacidad`() =
        pago("pago_captura_elegida", foto = "content://captura/1")
}

@Config(qualifiers = QUALIFIERS_TELEFONO)
internal class PagoCapturasTelefonoTest : PagoCapturasBase(PerfilCaptura.Telefono)

@Config(qualifiers = QUALIFIERS_TABLET)
internal class PagoCapturasTabletTest : PagoCapturasBase(PerfilCaptura.Tablet)
