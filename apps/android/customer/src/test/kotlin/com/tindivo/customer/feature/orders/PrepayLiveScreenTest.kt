package com.tindivo.customer.feature.orders

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.ClientInfo
import com.tindivo.core.network.SystemRepository
import com.tindivo.core.network.createOkHttpClient
import com.tindivo.core.network.generated.model.GetPrepayInfo200ResponseData
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.push.MemoryDataStore
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * El detalle con su ViewModel de pago real, leyendo lo que el servidor va contestando y con un reloj que mueve la prueba:
 * - C1P-R1-001: si no se sabe si el negocio puede confirmar el ingreso (`canConfirmDeliveryPayment` da `null`), la API retira
 *   número y QR y deja `proofOptional=true`: no se invita a transferir, tampoco a quien se guardó el número de antes.
 * - C1P-R1-002: la pastilla del plazo de pago se pone roja en el último tercio, con tope de 3 minutos (CUS-TRK-005).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class PrepayLiveScreenTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val scopeJob = Job()
    private var nanos = START_NANOS
    private val polls = Channel<Unit>(Channel.UNLIMITED)
    private val gateway = FakePrepayGateway()

    /** El pedido abierto; cambiarlo por otro ViewModel es salir y volver a abrirlo. */
    private var opened by mutableStateOf<PrepayViewModel?>(null)
    private var urgentColor = Color.Unspecified
    private var calmColor = Color.Unspecified

    @After
    fun tearDown() {
        scopeJob.cancel()
    }

    private fun viewModel(): PrepayViewModel {
        val client = createOkHttpClient(ClientInfo("customer", "0.1.0", "1"))
        val config =
            ConfigService(
                SystemRepository("http://127.0.0.1:9/api/v1", client, Dispatchers.Unconfined),
                "0.1.0",
                CoroutineScope(Dispatchers.Unconfined + scopeJob),
            )
        return PrepayViewModel(
            SavedStateHandle(mapOf("id" to ORDER_ID.toString())),
            gateway,
            FakeProofEncoder(StepGates()),
            FakeSessionStore(SessionState.SignedIn(PREPAY_ACCOUNT)),
            config,
            { nanos },
            { polls.receive() },
            ProofDoubts(MemoryDataStore(ProofDoubtsSnapshot())),
        )
    }

    private val order =
        OrderDetailUi(
            id = ORDER_ID,
            shortId = "ABCD2345",
            businessName = "Pollería Rosa",
            phase = OrderPhase.Active(TrackingStep.Preparing),
            headline = OrderHeadline.Progress(OrderHero.Preparing),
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
            offersOptionalProof = true,
            status = "preparing",
        )

    private fun prepaidOrder(totalMinutes: Int) =
        order.copy(
            headline = OrderHeadline.Progress(OrderHero.PayNow),
            offersOptionalProof = false,
            awaitingPrepayment = true,
            status = "awaiting_payment",
            prepaid = true,
            currentWait = CurrentWait(WaitKind.Payment, totalMinutes, totalMinutes * SECONDS_PER_MINUTE, nanos),
        )

    private fun answer(info: GetPrepayInfo200ResponseData) {
        gateway.infoResult = ApiResult.Success(info)
    }

    private fun mount(shown: OrderDetailUi) {
        opened = viewModel()
        composeRule.setContent {
            TindivoTheme {
                urgentColor = MaterialTheme.colorScheme.errorContainer
                calmColor = MaterialTheme.colorScheme.surfaceContainerHigh
                val viewModel = checkNotNull(opened)
                key(viewModel) {
                    PaymentWaitEffect(shown, viewModel::onPaymentWait)
                    OrderDetailScreen(
                        state = OrderDetailUiState.Loaded(shown),
                        onRetry = {},
                        onOpenLink = {},
                        onBack = {},
                        prepay = viewModel.state.collectAsStateWithLifecycle().value,
                        prepayActions =
                            PrepayActions(
                                load = viewModel::load,
                                onPhotoPicked = viewModel::onPhotoPicked,
                                onForeground = viewModel::onForeground,
                            ),
                        nanoClock = { nanos },
                    )
                }
            }
        }
        composeRule.waitForIdle()
    }

    private fun reopen() {
        composeRule.runOnIdle { opened = viewModel() }
        composeRule.waitForIdle()
    }

    /** El sondeo de la tarjeta vuelve a preguntar y el servidor contesta [info]. */
    private fun poll(info: GetPrepayInfo200ResponseData) {
        answer(info)
        val before = gateway.count("info")
        polls.trySend(Unit)
        composeRule.waitUntil { gateway.count("info") > before }
        composeRule.waitForIdle()
    }

    private fun count(text: String) = composeRule.onAllNodesWithText(text, substring = true)

    private fun assertInvitesToPay() {
        count("Paga a Pollería Rosa").assertCountEquals(1)
        count("Con Yape o Plin").assertCountEquals(1)
        count("987654321").assertCountEquals(1)
        count("Subir captura").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)
    }

    private fun assertDoesNotInviteToPay(
        title: String = "Espera antes de pagar",
        help: String = "Si ya pagaste, escríbenos",
    ) {
        for (invitation in INVITATIONS) count(invitation).assertCountEquals(0)
        count(title).assertCountEquals(1)
        count(help).assertCountEquals(1)
    }

    private fun pickPhoto() {
        composeRule.runOnIdle { checkNotNull(opened).onPhotoPicked("content://captura/1") }
        composeRule.waitForIdle()
    }

    @Test
    fun `C1P-R1-001 disponible, incierta y disponible otra vez, con el pedido abierto`() {
        answer(AVAILABLE)
        mount(order)
        assertInvitesToPay()

        poll(UNCERTAIN)
        assertDoesNotInviteToPay()
        count("Le pagas al motorizado cuando llegue.").assertCountEquals(1)
        count("Subir captura").assertCountEquals(0)

        // La tarjeta sigue preguntando: vuelve sola, sin tocar nada.
        poll(UNCERTAIN)
        assertDoesNotInviteToPay()
        poll(AVAILABLE)
        assertInvitesToPay()
    }

    @Test
    fun `C1P-R1-001 al reabrir el pedido con la capacidad incierta tampoco, y al reabrirlo ya disponible si`() {
        answer(AVAILABLE)
        mount(order)
        assertInvitesToPay()

        answer(UNCERTAIN)
        reopen()
        assertDoesNotInviteToPay()

        answer(AVAILABLE)
        reopen()
        assertInvitesToPay()
    }

    @Test
    fun `con los intentos agotados hay una sola indicacion, pagarle al motorizado, con cuenta o sin ella`() {
        answer(EXHAUSTED)
        mount(order)
        assertDoesNotInviteToPay(title = "No se aceptó tu captura")
        count("Le pagas al motorizado cuando llegue.").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)

        poll(EXHAUSTED.withoutAccount())
        assertDoesNotInviteToPay(title = "No se aceptó tu captura")
        count("Le pagas al motorizado cuando llegue.").assertCountEquals(1)
    }

    @Test
    fun `a quien ya eligio su captura y pierde la cuenta no se le dice que le pague al motorizado`() {
        answer(AVAILABLE)
        mount(order)
        pickPhoto()
        count("Enviar comprobante").assertCountEquals(1)

        poll(UNCERTAIN)
        assertDoesNotInviteToPay(title = "Tu captura no se envió", help = "Escríbenos por WhatsApp")
        count("No transfieras de nuevo. Escríbenos para revisarlo.").assertCountEquals(1)
        count("al motorizado").assertCountEquals(0)

        // Vuelve la cuenta: la captura elegida sigue ahí para enviarla.
        poll(AVAILABLE)
        count("Enviar comprobante").assertCountEquals(1)
        count("Adjunta la captura para enviar").assertCountEquals(0)
    }

    @Test
    fun `Pagare al motorizado se recuerda si la cuenta desaparece y vuelve`() {
        answer(AVAILABLE)
        mount(order)
        composeRule.onNodeWithText("Pagaré al motorizado al llegar").performScrollTo().performClick()
        count("Listo: le pagas al motorizado cuando llegue.").assertCountEquals(1)

        poll(UNCERTAIN)
        assertDoesNotInviteToPay()
        poll(AVAILABLE)
        count("Listo: le pagas al motorizado cuando llegue.").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(0)
    }

    @Test
    fun `el prepago obligatorio sin cuenta publicada no manda transferir y deja subir la captura`() {
        answer(prepayInfo().withoutAccount())
        mount(prepaidOrder(totalMinutes = 15))
        assertDoesNotInviteToPay()
        count("Paga tu pedido").assertCountEquals(0)
        count("Ahora te toca pagar").assertCountEquals(0)
        count("Paga ahora").assertCountEquals(0)
        count("al motorizado").assertCountEquals(0)
        count("Todavía no vemos a qué número pagar.").assertCountEquals(1)
        count("¿Ya pagaste? Sube tu captura").assertCountEquals(1)
        count("Te quedan 15 min").assertCountEquals(1)
    }

    @Test
    fun `el prepago obligatorio con cuenta sigue diciendo a quien pagar`() {
        answer(prepayInfo())
        mount(prepaidOrder(totalMinutes = 15))
        count("Paga tu pedido").assertCountEquals(1)
        count("Paga ahora").assertCountEquals(1)
        count("987654321").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)
    }

    @Test
    fun `C1P-R1-001 sin cuenta publicada no se manda pagar, y quien ya pago puede subir su captura`() {
        answer(AVAILABLE.withoutAccount())
        mount(order)
        assertDoesNotInviteToPay()
        count("Todavía no vemos a qué número pagar.").assertCountEquals(1)
        count("¿Ya pagaste? Sube tu captura").assertCountEquals(1)

        composeRule.onNodeWithText("Pagaré al motorizado al llegar").performScrollTo().performClick()
        count("Listo: le pagas al motorizado cuando llegue.").assertCountEquals(1)
    }

    @Test
    fun `C1P-R1-001 sin cuenta, el pago confirmado y la captura en revision siguen diciendolo`() {
        answer(UNCERTAIN.copy(proofAttempt = 1, paymentProofStatus = "pending"))
        mount(order)
        count("Captura enviada").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)

        poll(UNCERTAIN.copy(paymentVerifiedAt = "2026-12-28T15:00:00Z"))
        count("Pago confirmado").assertCountEquals(1)
        count("Espera antes de pagar").assertCountEquals(0)
    }

    /** El fondo de la pastilla con [text]: la esquina de su texto, donde no hay letras. */
    private fun pillColor(text: String): Color = composeRule.onNodeWithText(text).captureToImage().toPixelMap()[0, 0]

    /** Deja [leftSeconds] del plazo en el reloj y vuelve a la vista, como al regresar de Yape. */
    private fun leave(
        leftSeconds: Long,
        totalMinutes: Int,
    ) {
        nanos = START_NANOS + (totalMinutes * SECONDS_PER_MINUTE - leftSeconds) * NANOS_PER_SECOND
        composeRule.runOnIdle { checkNotNull(opened).onForeground() }
        composeRule.waitForIdle()
    }

    private fun assertTurnsRedAt(
        totalMinutes: Int,
        before: Pair<Long, String>,
        at: Pair<Long, String>,
        after: Pair<Long, String>,
    ) {
        answer(prepayInfo())
        mount(prepaidOrder(totalMinutes))
        leave(before.first, totalMinutes)
        assertEquals("$totalMinutes min, justo antes", calmColor, pillColor(before.second))
        leave(at.first, totalMinutes)
        assertEquals("$totalMinutes min, en el umbral", urgentColor, pillColor(at.second))
        leave(after.first, totalMinutes)
        assertEquals("$totalMinutes min, después", urgentColor, pillColor(after.second))
        assertEquals(PrepayCountdown.Remaining(minutesOf(after.first), urgent = true), opened?.state?.value?.countdown)
    }

    private fun minutesOf(seconds: Long) = (seconds + SECONDS_PER_MINUTE - 1) / SECONDS_PER_MINUTE

    @Test
    fun `C1P-R1-002 con 15 min la pastilla se pone roja en 180 s`() =
        assertTurnsRedAt(15, 181L to "Te quedan 4 min", 180L to "Te quedan 3 min", 179L to "Te quedan 3 min")

    @Test
    fun `C1P-R1-002 con 8 min la pastilla se pone roja en 160 s`() =
        assertTurnsRedAt(8, 161L to "Te quedan 3 min", 160L to "Te quedan 3 min", 159L to "Te quedan 3 min")

    @Test
    fun `C1P-R1-002 con 3 min la pastilla se pone roja en 60 s`() =
        assertTurnsRedAt(3, 61L to "Te quedan 2 min", 60L to "Te queda 1 min", 59L to "Te queda 1 min")

    private companion object {
        const val START_NANOS = 7_000_000_000L
        const val NANOS_PER_SECOND = 1_000_000_000L
        const val SECONDS_PER_MINUTE = 60L

        /** Todo lo que manda o enseña cómo transferir. */
        val INVITATIONS =
            listOf(
                "Paga a ",
                "Con Yape o Plin",
                "Transfiere exacto",
                "Copia el número",
                "en Yape",
                "987654321",
                "Ver QR",
            )

        val AVAILABLE = prepayInfo(status = "preparing", proofOptional = true)

        /** Lo que manda `prepay-info` con `confirmable = null`: sin cuenta ni permiso de subir, pero aún opcional. */
        val UNCERTAIN = prepayInfo(status = "preparing", proofOptional = true, canUploadProof = false).withoutAccount()

        val EXHAUSTED =
            prepayInfo(
                status = "preparing",
                proofOptional = true,
                canUploadProof = false,
                proofAttempt = 2,
                paymentProofStatus = "rejected",
            )

        fun GetPrepayInfo200ResponseData.withoutAccount() = copy(yapeNumber = null, qrUrl = null, paymentQr = null)
    }
}
