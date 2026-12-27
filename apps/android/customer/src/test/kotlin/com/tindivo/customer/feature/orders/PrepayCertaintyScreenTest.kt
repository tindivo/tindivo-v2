package com.tindivo.customer.feature.orders

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import androidx.datastore.core.DataStore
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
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
    private val encoder = FakeProofEncoder(gates)
    private val doubts = MemoryDataStore(ProofDoubtsSnapshot())
    private val disk = FlakyDataStore(doubts)

    /** El disco contesta cuando la prueba lo completa. */
    private var diskGate = CompletableDeferred(Unit)
    private val slowDisk =
        object : DataStore<ProofDoubtsSnapshot> by disk {
            override suspend fun updateData(
                transform: suspend (t: ProofDoubtsSnapshot) -> ProofDoubtsSnapshot,
            ): ProofDoubtsSnapshot {
                diskGate.await()
                return disk.updateData(transform)
            }
        }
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
            encoder,
            FakeSessionStore(SessionState.SignedIn(PREPAY_ACCOUNT)),
            ConfigService(
                SystemRepository("http://127.0.0.1:9/api/v1", client, Dispatchers.Unconfined),
                "0.1.0",
                CoroutineScope(Dispatchers.Unconfined + scopeJob),
            ),
            clock,
            PollingDelay { awaitCancellation() },
            ProofDoubts(slowDisk),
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
    fun `C1D-003 si el pago opcional se deja de ofrecer y vuelve, el aviso sigue y no se ensena a quien pagar`() {
        val offered = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
        gateway.infoResult = offered
        mount(optionalProof())
        sendWithLostAnswer()

        gateway.infoResult = ApiResult.Success(prepayInfo(status = "preparing", canUploadProof = false))
        compose.runOnUiThread { viewModel.load() }
        compose.waitForIdle()
        assertUncertain()
        count("No transfieras de nuevo. Escríbenos para revisarlo.").assertCountEquals(1)
        count("Pagaré al motorizado al llegar").assertCountEquals(0)

        gateway.infoResult = offered
        compose.runOnUiThread { viewModel.load() }
        compose.waitForIdle()
        assertUncertain()

        // Terminado el pedido ya no queda nada que avisar.
        show(optionalProof().copy(status = "delivered", offersOptionalProof = false, phase = OrderPhase.Delivered))
        count("No sabemos si llegó tu captura").assertCountEquals(0)
        assertEquals(emptyList<ProofDoubt>(), doubts.data.value.doubts)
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

    /** Un teléfono pequeño de los de ahora, 360 × 800, sin las barras del sistema. */
    @Test
    @Config(qualifiers = "w360dp-h740dp-xhdpi")
    fun `C1D-003 una captura que no llego a subirse no es incierta, pero tampoco se manda pagar otra vez`() {
        mount(awaitingPayment(paymentWait()))
        gateway.slotResults += ApiResult.Failure(AppError.Network(IOException("sin red")))
        compose.runOnUiThread {
            viewModel.onPhotoPicked("content://x/1")
            viewModel.send()
        }
        compose.waitForIdle()

        count("No sabemos si llegó tu captura").assertCountEquals(0)
        count("No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.").assertCountEquals(1)
        assertNotSent()
        // Un solo botón principal: reintentar, a la vista sin bajar.
        val retry = compose.onAllNodesWithText("Reintentar")[0].getUnclippedBoundsInRoot()
        assertTrue("$retry", retry.top >= 0.dp && retry.bottom <= 740.dp)
        count("Reintentar").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(0)

        compose.onAllNodesWithText("Reintentar")[0].performScrollTo().performClick()
        compose.waitForIdle()
        count("Captura enviada").assertCountEquals(1)
    }

    /** Se queda subiendo: solo el estado y la foto, sin alarmar a quien hizo todo bien. */
    private fun assertOnlyUploading() {
        gates.hold("upload")
        compose.runOnUiThread {
            viewModel.onPhotoPicked("content://x/1")
            viewModel.send()
        }
        compose.waitForIdle()

        count("Subiendo…").assertCountEquals(1)
        count("No salgas todavía.").assertCountEquals(1)
        compose.onAllNodesWithContentDescription("Vista previa de tu captura de pago").assertCountEquals(1)
        assertNothingToPayWith()
        count("Espera antes de pagar").assertCountEquals(0)
        count("no lo hagas de nuevo", substring = true).assertCountEquals(0)
        count("¿Ya pagaste?", substring = true).assertCountEquals(0)
        count("Todavía no pagué").assertCountEquals(0)

        compose.runOnUiThread { gates.release("upload") }
        compose.waitForIdle()
        count("Captura enviada").assertCountEquals(1)
    }

    @Test
    fun `mientras sube la captura del prepago solo se ve que sube y la foto`() {
        mount(awaitingPayment(paymentWait()))
        assertOnlyUploading()
    }

    @Test
    fun `mientras sube la captura del pago opcional solo se ve que sube y la foto`() {
        gateway.infoResult = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
        mount(optionalProof())
        assertOnlyUploading()
    }

    @Test
    fun `si la captura no se puede leer, el boton principal es elegir otra`() {
        mount(awaitingPayment(paymentWait()))
        encoder.result = { EncodedProof.Unreadable }
        compose.runOnUiThread {
            viewModel.onPhotoPicked("content://x/1")
            viewModel.send()
        }
        compose.waitForIdle()

        count("Elegir otra captura").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(0)
        assertNotSent()
    }

    @Test
    fun `retirada la oferta opcional tras un fallo queda el aviso y como escribir, sin nada con que pagar`() {
        gateway.infoResult = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
        mount(optionalProof())
        gateway.slotResults += offline()
        compose.runOnUiThread {
            viewModel.onPhotoPicked("content://x/1")
            viewModel.send()
        }
        compose.waitForIdle()
        gateway.infoResult = ApiResult.Success(prepayInfo(status = "preparing", canUploadProof = false))
        compose.runOnUiThread { viewModel.load() }
        compose.waitForIdle()

        assertNothingToPayWith()
        count("Tu captura no se envió").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)
        count("No transfieras de nuevo. Escríbenos para revisarlo.").assertCountEquals(1)
        count("Escríbenos por WhatsApp").assertCountEquals(1)
        count("sube tu captura", substring = true).assertCountEquals(0)
        count("Subir captura").assertCountEquals(0)
        count("No sabemos si llegó tu captura").assertCountEquals(0)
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
        assertNotSent()
        val notSaved = "No pudimos enviarla: tu celular no guardó el envío. Libera espacio e inténtalo de nuevo."
        count(notSaved).assertCountEquals(1)
        count("Reintentar").assertCountEquals(1)

        // Con el celular todavía lleno, decir que no pagó tampoco enseña a quién pagar.
        tapNotPaidYet()
        assertNotSent()
        count(BLOCKED).assertCountEquals(1)
    }

    @Test
    fun `C1D-003 mientras no se lee del celular si quedo una captura en duda no se dice Paga`() {
        doubts.data.value =
            ProofDoubtsSnapshot(doubts = listOf(ProofDoubt(PREPAY_ACCOUNT, ORDER_ID.toString(), attempt = 0)))
        diskGate = CompletableDeferred()

        mount(awaitingPayment(paymentWait()))
        assertNothingToPayWith()

        diskGate.complete(Unit)
        compose.waitForIdle()
        assertUncertain()
    }

    @Test
    fun `C1D-003 leido que no quedo ninguna se manda pagar, y al recargar no se dice Paga hasta volver a leerlo`() {
        mount(awaitingPayment(paymentWait()))
        assertPayable()

        diskGate = CompletableDeferred()
        compose.runOnUiThread { viewModel.load() }
        compose.waitForIdle()
        assertNothingToPayWith()

        diskGate.complete(Unit)
        compose.waitForIdle()
        assertPayable()
    }

    @Test
    fun `C1D-003 con la captura enviada, girar sin poder leer prepay-info no vuelve a mandar pagar`() {
        mount(awaitingPayment(paymentWait()))
        compose.runOnUiThread {
            viewModel.onPhotoPicked("content://x/1")
            viewModel.send()
        }
        compose.waitForIdle()
        count("Captura enviada").assertCountEquals(1)

        // El detalle va atrasado: todavía espera el pago.
        gateway.infoResult = offline()
        compose.runOnUiThread { viewModel.load() }
        compose.waitForIdle()

        count("Captura enviada").assertCountEquals(1)
        assertNothingToPayWith()
    }

    @Test
    fun `C1D-003 con el celular lleno, Todavia no pague dice que falta espacio y no ensena a quien pagar`() {
        disk.failWrites = true
        mount(awaitingPayment(paymentWait()))
        assertRecordUnknown()

        tapNotPaidYet()
        assertRecordUnknown()
        count(BLOCKED).assertCountEquals(1)

        disk.failWrites = false
        tapNotPaidYet()
        assertPayable()
        count(BLOCKED).assertCountEquals(0)
    }

    private fun tapNotPaidYet() {
        compose.onAllNodesWithText("Todavía no pagué")[0].performScrollTo().performClick()
        compose.waitForIdle()
    }

    // --- C1D-005 ---

    @Test
    fun `C1D-005 con el registro perdido no se manda pagar, y quien no pago lo dice y ve como`() {
        doubts.data.value = ProofDoubtsSnapshot(lost = true)
        mount(awaitingPayment(paymentWait()))

        assertRecordUnknown()
        count("¿Ya pagaste? Sube tu captura").assertCountEquals(1)
        count("Subir captura").assertCountEquals(1)

        tapNotPaidYet()

        assertPayable()
        count("Espera antes de pagar").assertCountEquals(0)
    }

    @Test
    fun `C1D-005 con el registro perdido el pago opcional tampoco se ofrece, y tiene la misma salida`() {
        doubts.data.value = ProofDoubtsSnapshot(lost = true)
        gateway.infoResult = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
        mount(optionalProof())

        assertRecordUnknown()

        tapNotPaidYet()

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

    /** Se sabe que no llegó: se dice una vez, sin volver a preguntar si ya pagó. */
    private fun assertNotSent() {
        assertRecordUnknown(title = "Tu captura no se envió")
        count("Espera antes de pagar").assertCountEquals(0)
        count("¿Ya pagaste? Sube tu captura").assertCountEquals(0)
    }

    private fun assertRecordUnknown(title: String = "Espera antes de pagar") {
        assertNothingToPayWith()
        count(title).assertCountEquals(1)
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
        const val BLOCKED = "Tu celular no pudo guardar tu respuesta. Libera espacio e inténtalo de nuevo."
        const val SLEPT_NANOS = 200_000_000_000L
    }
}
