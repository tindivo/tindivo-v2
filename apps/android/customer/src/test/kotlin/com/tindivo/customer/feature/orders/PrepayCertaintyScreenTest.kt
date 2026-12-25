package com.tindivo.customer.feature.orders

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.ClientInfo
import com.tindivo.core.network.RetryInterceptor
import com.tindivo.core.network.SystemRepository
import com.tindivo.core.network.createOkHttpClient
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.feature.deleteaccount.FlakyDataStore
import com.tindivo.customer.push.MemoryDataStore
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.io.IOException

/**
 * Lote C1 (Codex, Ronda 1), en la pantalla del detalle con el ViewModel de pago real: solo se manda transferir cuando
 * consta que todavía se puede y que no se pagó ya. La transferencia se hace fuera de la app: nadie la para.
 * - C1D-001: sin saber el plazo.
 * - C1D-002: con el pago ya confirmado en el detalle, diga lo que diga `prepay-info`.
 * - C1D-003: con una captura cuya respuesta se perdió, o que el celular no pudo anotar.
 * - C1D-005: sin saber si hubo una captura así, porque el registro se perdió.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class PrepayCertaintyScreenTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val scopeJob = Job()
    private var nanos = START_NANOS
    private val clock = MonotonicClock { nanos }
    private val gates = StepGates()
    private val gateway = FakePrepayGateway(gates)
    private val doubts = MemoryDataStore(ProofDoubtsSnapshot())
    private val disk = FlakyDataStore(doubts)
    private var order by mutableStateOf(awaitingPayment(null))

    @After
    fun tearDown() {
        scopeJob.cancel()
    }

    private val viewModel by lazy {
        val client =
            createOkHttpClient(
                ClientInfo("customer", "0.1.0", "1"),
                retry = RetryInterceptor(sleeper = { _, _ -> }),
            )
        PrepayViewModel(
            SavedStateHandle(mapOf("id" to ORDER_ID.toString())),
            gateway,
            FakeProofEncoder(gates),
            FakeSessionStore(SessionState.SignedIn(PREPAY_ACCOUNT)),
            ConfigService(
                SystemRepository("http://127.0.0.1:9/api/v1", client, Dispatchers.Unconfined),
                "0.1.0",
                CoroutineScope(Dispatchers.Unconfined + scopeJob),
            ),
            clock,
            PollingDelay { awaitCancellation() },
            ProofDoubts(disk),
        )
    }

    private fun awaitingPayment(wait: CurrentWait?) =
        OrderDetailUi(
            id = ORDER_ID,
            shortId = "ABCD2345",
            businessName = "Pollería Rosa",
            phase = OrderPhase.Active(TrackingStep.Preparing),
            headline = OrderHeadline.Progress(OrderHero.PayNow),
            isPickup = false,
            lines = emptyList(),
            deliveryFee = "S/ 4.00",
            total = "S/ 43.50",
            totalPaid = false,
            cash = null,
            address = "Jr. Lima 214",
            reference = null,
            customerNotes = null,
            driver = null,
            appealViaSupport = false,
            awaitingPrepayment = true,
            status = "awaiting_payment",
            currentWait = wait,
            prepaid = true,
        )

    /** Pago único: el pedido ya está en cocina y subir la captura es opcional. */
    private fun optionalProof() =
        awaitingPayment(null).copy(
            headline = OrderHeadline.Progress(OrderHero.Preparing),
            awaitingPrepayment = false,
            offersOptionalProof = true,
            status = "preparing",
            prepaid = false,
        )

    private fun paymentWait(seconds: Long = 120) = CurrentWait(WaitKind.Payment, PAYMENT_TOTAL_MINUTES, seconds, nanos)

    private fun mount(start: OrderDetailUi) {
        order = start
        compose.setContent {
            TindivoTheme {
                PaymentWaitEffect(order, viewModel::onPaymentWait)
                val prepay = viewModel.state.collectAsStateWithLifecycle().value
                OrderDetailScreen(
                    state = OrderDetailUiState.Loaded(order),
                    onRetry = {},
                    onOpenLink = {},
                    onBack = {},
                    prepay = prepay,
                    prepayActions =
                        PrepayActions(
                            load = viewModel::load,
                            retryInfo = viewModel::load,
                            onPhotoPicked = viewModel::onPhotoPicked,
                            send = viewModel::send,
                            notPaidYet = viewModel::onNotPaidYet,
                            onForeground = viewModel::onForeground,
                        ),
                    nanoClock = clock::nanos,
                )
            }
        }
        compose.waitForIdle()
    }

    private fun show(next: OrderDetailUi) {
        order = next
        compose.waitForIdle()
    }

    private fun count(
        text: String,
        substring: Boolean = false,
    ) = compose.onAllNodesWithText(text, substring = substring)

    /** Ni una orden de pagar ni nada con qué hacerlo, en toda la pantalla. */
    private fun assertNothingToPayWith() {
        count("Paga ahora", substring = true).assertCountEquals(0)
        count("Paga tu pedido").assertCountEquals(0)
        count("Paga a ", substring = true).assertCountEquals(0)
        count("Ahora te toca pagar", substring = true).assertCountEquals(0)
        count("Con Yape o Plin").assertCountEquals(0)
        count("Transfiere exacto").assertCountEquals(0)
        count("Copia el número").assertCountEquals(0)
        count("987654321").assertCountEquals(0)
        count("Ver QR").assertCountEquals(0)
    }

    private fun assertPayable() {
        count("Restaurante confirmó. Paga ahora").assertCountEquals(1)
        count("Paga tu pedido").assertCountEquals(1)
        count("Transfiere exacto").assertCountEquals(1)
        count("987654321").assertCountEquals(1)
    }

    // --- C1D-001 ---

    @Test
    fun `C1D-001 sin plazo no se manda transferir, no se dice que vencio y queda como avisar y subir la captura`() {
        mount(awaitingPayment(null))

        assertNothingToPayWith()
        count("Espera antes de pagar").assertCountEquals(1)
        count("Se acabó el tiempo para pagar").assertCountEquals(0)
        count("Te queda", substring = true).assertCountEquals(0)
        // Quien ya transfirió antes de que se perdiera el plazo no queda sin salida.
        count("¿Ya pagaste? Sube tu captura").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(1)
        count("Escríbenos por WhatsApp").assertCountEquals(1)
    }

    @Test
    fun `C1D-001 un plazo de otro tipo tampoco alcanza para mandar transferir`() {
        mount(awaitingPayment(paymentWait().copy(kind = WaitKind.ProofReview)))

        assertNothingToPayWith()
        count("Espera antes de pagar").assertCountEquals(1)
    }

    @Test
    fun `C1D-001 si el plazo deja de llegar se retiran los datos y la siguiente lectura buena los devuelve`() {
        mount(awaitingPayment(paymentWait()))
        assertPayable()
        count("Te quedan 2 min").assertCountEquals(1)

        show(awaitingPayment(null))
        assertNothingToPayWith()
        count("Espera antes de pagar").assertCountEquals(1)
        count("Te quedan", substring = true).assertCountEquals(0)

        show(awaitingPayment(paymentWait(seconds = 60)))
        assertPayable()
        count("Te queda 1 min").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)
    }

    @Test
    fun `C1D-001 sin plazo y sin los datos del pago la pantalla tampoco manda pagar`() {
        gateway.infoResult = offline()
        mount(awaitingPayment(null))

        assertNothingToPayWith()
        count("No pudimos cargar los datos para pagar.").assertCountEquals(1)
        count("Reintentar").assertCountEquals(1)
    }

    @Test
    fun `C1D-001 el pago opcional no tiene plazo y sigue ofreciendo pagar`() {
        gateway.infoResult = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
        mount(optionalProof())

        count("Paga a Pollería Rosa").assertCountEquals(1)
        count("987654321").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)
    }

    // --- C1D-002 ---

    @Test
    fun `C1D-002 al confirmarse el pago en el detalle desaparece la oferta y una lectura vieja no la revive`() {
        val unpaid = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
        gateway.infoResult = unpaid
        mount(optionalProof())
        count("Paga a Pollería Rosa").assertCountEquals(1)

        // Con la oferta a la vista, en la misma lectura del detalle que trae la confirmación.
        show(optionalProof().copy(totalPaid = true))
        assertPaid()

        // Una lectura atrasada de `prepay-info` llega después y todavía dice que falta pagar.
        val old = gateway.parkNextInfo()
        compose.runOnUiThread { viewModel.load() }
        compose.runOnUiThread { old.complete(unpaid) }
        compose.waitForIdle()
        assertPaid()
    }

    @Test
    fun `C1D-002 abrir un pedido ya confirmado sin poder leer prepay-info no ofrece pagar`() {
        gateway.infoResult = offline()
        mount(optionalProof().copy(totalPaid = true))
        assertPaid()
        count("No pudimos cargar los datos para pagar.").assertCountEquals(0)
    }

    @Test
    fun `C1D-002 un prepago confirmado cuyo estado aun no avanzo tampoco manda pagar`() {
        mount(awaitingPayment(paymentWait()))
        assertPayable()

        show(awaitingPayment(paymentWait()).copy(totalPaid = true))
        assertPaid()
        count("Te quedan", substring = true).assertCountEquals(0)
    }

    private fun assertPaid() {
        assertNothingToPayWith()
        count("Pago confirmado").assertCountEquals(1)
        count("El negocio confirmó tu pago.").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(0)
        count("Subir captura").assertCountEquals(0)
        count("Pagaré al motorizado al llegar").assertCountEquals(0)
    }

    // --- C1D-003 ---

    /** Envía una captura cuya confirmación se pierde: el PUT llegó, la respuesta de confirmar no. */
    private fun sendWithLostAnswer() {
        gateway.confirmResults += offline()
        compose.runOnUiThread {
            viewModel.onPhotoPicked("content://x/1")
            viewModel.send()
        }
        compose.waitForIdle()
    }

    @Test
    fun `C1D-003 con la respuesta perdida no se vuelve a mandar pagar y se puede reenviar la misma captura`() {
        mount(awaitingPayment(paymentWait()))
        assertPayable()

        sendWithLostAnswer()

        assertUncertain()
        count("Volver a enviar la captura").assertCountEquals(1)
        // No consta que no llegó: no se afirma.
        count("No pudimos enviarlo", substring = true).assertCountEquals(0)

        compose.onAllNodesWithText("Volver a enviar la captura")[0].performScrollTo().performClick()
        compose.waitForIdle()

        count("Captura enviada").assertCountEquals(1)
        assertNothingToPayWith()
        assertEquals(1, gateway.uploaded.size)
        assertEquals(1, gateway.confirmedPaths.distinct().size)
    }

    @Test
    fun `C1D-003 con la captura incierta y los datos sin leer se pueden volver a pedir`() {
        mount(awaitingPayment(paymentWait()))
        sendWithLostAnswer()
        gateway.infoResult = offline()

        compose.runOnUiThread { viewModel.load() }
        compose.waitForIdle()

        assertUncertain()
        count("Volver a enviar la captura").assertCountEquals(0)
        count("Reintentar").assertCountEquals(1)
    }

    @Test
    fun `C1D-003 al reabrir el pedido con la captura incierta tampoco se manda pagar`() {
        doubts.data.value =
            ProofDoubtsSnapshot(doubts = listOf(ProofDoubt(PREPAY_ACCOUNT, ORDER_ID.toString(), attempt = 0)))

        mount(awaitingPayment(paymentWait()))

        assertUncertain()
        // La foto de antes ya no está: se ofrece elegirla otra vez, y la ayuda sigue ahí.
        count("Subir captura").assertCountEquals(1)
        count("Escríbenos por WhatsApp").assertCountEquals(1)
    }

    @Test
    fun `M-2 si el servidor rechaza el reenvio ya no se dice que no se sabe, y sigue sin mandarse pagar`() {
        mount(awaitingPayment(paymentWait()))
        sendWithLostAnswer()
        gateway.confirmResults += ApiResult.Failure(AppError.Known(ApiErrorCode.Forbidden, 403, "Ruta inválida"))
        gateway.infoResult = offline()

        compose.runOnUiThread { viewModel.send() }
        compose.waitForIdle()

        count("No sabemos si llegó tu captura").assertCountEquals(0)
        count("No se aceptó tu captura").assertCountEquals(1)
        count("No transfieras de nuevo. Escríbenos para revisarlo.").assertCountEquals(1)
        count("Reintentar").assertCountEquals(1)
        count("Volver a enviar la captura").assertCountEquals(0)
        assertNothingToPayWith()
    }

    @Test
    fun `M-1 en el pago opcional la respuesta perdida no vuelve a pedir el pago`() {
        gateway.infoResult = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
        mount(optionalProof())
        count("Paga a Pollería Rosa").assertCountEquals(1)

        sendWithLostAnswer()

        assertUncertain()
    }

    @Test
    fun `C1D-003 si la relectura dice que la captura llego queda enviada`() {
        mount(awaitingPayment(paymentWait()))
        gateway.infoResult =
            ApiResult.Success(prepayInfo(status = "validando", canUploadProof = false, paymentProofStatus = "pending"))

        sendWithLostAnswer()

        count("Captura enviada").assertCountEquals(1)
        count("Recibimos tu comprobante. El negocio lo está revisando.").assertCountEquals(1)
        count("No sabemos si llegó tu captura").assertCountEquals(0)
        assertNothingToPayWith()
    }

    @Test
    fun `C1D-003 vencido el plazo con la captura incierta no se afirma que vencio ni se ofrece reenviar`() {
        mount(awaitingPayment(paymentWait()))
        sendWithLostAnswer()

        nanos += SLEPT_NANOS
        compose.runOnUiThread { viewModel.onForeground() }
        compose.waitForIdle()

        assertUncertain()
        count("Se acabó el tiempo para pagar").assertCountEquals(0)
        count("Volver a enviar la captura").assertCountEquals(0)
    }

    @Test
    fun `C1D-003 una captura que no llego a subirse no es incierta`() {
        mount(awaitingPayment(paymentWait()))
        gateway.slotResults += ApiResult.Failure(AppError.Network(IOException("sin red")))
        compose.runOnUiThread {
            viewModel.onPhotoPicked("content://x/1")
            viewModel.send()
        }
        compose.waitForIdle()

        count("No sabemos si llegó tu captura").assertCountEquals(0)
        count("No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.").assertCountEquals(1)
        assertPayable()
    }

    @Test
    fun `C1D-003 en el pago opcional con la respuesta y la relectura perdidas tampoco se manda pagar`() {
        gateway.infoResult = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
        mount(optionalProof())
        count("Paga a Pollería Rosa").assertCountEquals(1)
        gateway.infoResult = offline()

        sendWithLostAnswer()

        assertUncertain()
        count("Pagaré al motorizado al llegar").assertCountEquals(0)
    }

    @Test
    fun `C1D-003 si el celular no guarda el envio se dice, no se manda pagar y se puede reintentar`() {
        mount(awaitingPayment(paymentWait()))
        disk.failWrites = true

        sendWithLostAnswer()

        assertEquals(0, gateway.confirmedPaths.size)
        assertRecordUnknown()
        val notSaved = "No pudimos enviarla: tu celular no guardó el envío. Libera espacio e inténtalo de nuevo."
        count(notSaved).assertCountEquals(1)
        count("Reintentar").assertCountEquals(1)
    }

    // --- C1D-005 ---

    @Test
    fun `C1D-005 con el registro perdido no se manda pagar, y quien no pago lo dice y ve como`() {
        doubts.data.value = ProofDoubtsSnapshot(lost = true)
        mount(awaitingPayment(paymentWait()))

        assertRecordUnknown()
        count("¿Ya pagaste? Sube tu captura").assertCountEquals(1)
        count("Subir captura").assertCountEquals(1)

        compose.onAllNodesWithText("Todavía no pagué")[0].performScrollTo().performClick()
        compose.waitForIdle()

        assertPayable()
        count("Espera antes de pagar").assertCountEquals(0)
    }

    @Test
    fun `C1D-005 con el registro perdido el pago opcional tampoco se ofrece, y tiene la misma salida`() {
        doubts.data.value = ProofDoubtsSnapshot(lost = true)
        gateway.infoResult = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
        mount(optionalProof())

        assertRecordUnknown()

        compose.onAllNodesWithText("Todavía no pagué")[0].performScrollTo().performClick()
        compose.waitForIdle()

        count("Paga a Pollería Rosa").assertCountEquals(1)
        count("987654321").assertCountEquals(1)
    }

    @Test
    fun `C1D-005 con el registro perdido y los datos sin leer quedan reintentar y escribir`() {
        doubts.data.value = ProofDoubtsSnapshot(lost = true)
        gateway.infoResult = offline()
        mount(awaitingPayment(paymentWait()))

        assertNothingToPayWith()
        count("Reintentar").assertCountEquals(1)
        count("Escríbenos por WhatsApp").assertCountEquals(1)
        count("Todavía no pagué").assertCountEquals(0)
    }

    private fun assertRecordUnknown() {
        assertNothingToPayWith()
        count("Espera antes de pagar").assertCountEquals(1)
        count("Si ya transferiste, no lo hagas de nuevo: sube tu captura o escríbenos.").assertCountEquals(1)
        count("Todavía no pagué").assertCountEquals(1)
        count("Escríbenos por WhatsApp").assertCountEquals(1)
    }

    private fun assertUncertain() {
        assertNothingToPayWith()
        count("No sabemos si llegó tu captura").assertCountEquals(1)
        count("No transfieras de nuevo", substring = true).assertCountEquals(1)
        count("Escríbenos por WhatsApp").assertCountEquals(1)
    }

    private fun <T> offline(): ApiResult<T> = ApiResult.Failure(AppError.Network(IOException("sin red")))

    private companion object {
        const val START_NANOS = 7_000_000_000L
        const val PAYMENT_TOTAL_MINUTES = 15
        const val SLEPT_NANOS = 200_000_000_000L
    }
}
