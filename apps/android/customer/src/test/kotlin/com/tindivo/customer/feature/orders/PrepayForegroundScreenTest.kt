package com.tindivo.customer.feature.orders

import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.LocalLifecycleOwner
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

/**
 * C1-002 (Ronda 2), en la pantalla: el detalle en `awaiting_payment` con «Te quedan 2 min», la actividad pasa a segundo
 * plano, el aparato duerme 200 s y vuelve, sin un `currentWait` nuevo (la consulta del detalle se retiene o falla) y SIN
 * tocar «Enviar». Al volver (a RESUMED, o solo a STARTED: visible sin foco) desaparecen los minutos de antes y la
 * sección dice que el plazo venció. Se monta como `OrderDetailDestination` (el ViewModel de pago real,
 * `collectAsStateWithLifecycle` y el mismo reloj monótono), sin Hilt ni los demás ViewModels del detalle.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class PrepayForegroundScreenTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val scopeJob = Job()

    /** El reloj monótono de la prueba: solo avanza cuando la prueba lo dice (el aparato durmió). */
    private var nanos = START_NANOS
    private val clock = MonotonicClock { nanos }

    @After
    fun tearDown() {
        scopeJob.cancel()
    }

    private fun prepayViewModel(
        gates: StepGates = StepGates(),
        gateway: FakePrepayGateway = FakePrepayGateway(gates),
    ): PrepayViewModel {
        // La sección solo le avisa un 426 a `ConfigService`; nunca lee `/config`, así que el servidor no hace falta.
        val client =
            createOkHttpClient(
                ClientInfo("customer", "0.1.0", "1"),
                retry =
                    RetryInterceptor(sleeper = {
                        _,
                        _,
                        ->
                    }),
            )
        val configService =
            ConfigService(
                SystemRepository("http://127.0.0.1:9/api/v1", client, Dispatchers.Unconfined),
                "0.1.0",
                CoroutineScope(Dispatchers.Unconfined + scopeJob),
            )
        return PrepayViewModel(
            SavedStateHandle(mapOf("id" to ORDER_ID.toString())),
            gateway,
            FakeProofEncoder(gates),
            FakeSessionStore(SessionState.SignedIn(PREPAY_ACCOUNT)),
            configService,
            clock,
            PollingDelay { awaitCancellation() },
            ProofDoubts(MemoryDataStore(ProofDoubtsSnapshot())),
        )
    }

    private fun awaitingPayment(wait: CurrentWait) =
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

    private fun count(
        text: String,
        substring: Boolean = false,
    ) = compose.onAllNodesWithText(text, substring = substring)

    /**
     * El ciclo de vida que ve la pantalla, movido a mano: como el de la entrada de navegación, que puede quedarse en
     * STARTED (sin foco, o mientras dura la transición de regreso) con la actividad a la vista.
     */
    private class ScreenLifecycle : LifecycleOwner {
        val registry = LifecycleRegistry.createUnsafe(this).apply { currentState = Lifecycle.State.RESUMED }
        override val lifecycle: Lifecycle get() = registry
    }

    /**
     * Monta el detalle como `OrderDetailDestination` y lo deja con «Te quedan 2 min» a la vista. Con [screen], la
     * pantalla ve ese ciclo de vida en lugar del de la actividad.
     */
    private fun mountWithTwoMinutes(
        viewModel: PrepayViewModel,
        screen: ScreenLifecycle? = null,
    ) {
        val order = awaitingPayment(CurrentWait(WaitKind.Payment, PAYMENT_TOTAL_MINUTES, 120, nanos))
        compose.setContent {
            val owner = screen ?: LocalLifecycleOwner.current
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                DetailWithPrepay(order, viewModel)
            }
        }
        compose.waitForIdle()
        count("Te quedan 2 min").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(1)
        count("Restaurante confirmó. Paga ahora").assertCountEquals(1)
        count("Se acabó el tiempo para pagar").assertCountEquals(0)
    }

    @Composable
    private fun DetailWithPrepay(
        order: OrderDetailUi,
        viewModel: PrepayViewModel,
    ) {
        TindivoTheme {
            // Como `OrderDetailDestination`: el plazo del detalle va al ViewModel y la pantalla lee su estado.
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
                        onForeground = viewModel::onForeground,
                    ),
                nanoClock = clock::nanos,
            )
        }
    }

    /** A segundo plano, el aparato duerme más allá del plazo y la actividad vuelve a [back]; nadie toca «Enviar». */
    private fun sleepPastDeadlineAndReturnTo(back: Lifecycle.State) {
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        nanos += SLEPT_NANOS
        compose.activityRule.scenario.moveToState(back)
        var current: Lifecycle.State? = null
        compose.activityRule.scenario.onActivity { current = it.lifecycle.currentState }
        assertEquals(back, current)
    }

    @Test
    fun `C1-002 al volver a primer plano tras vencer el plazo dormido la pantalla dice que vencio sin tocar Enviar`() {
        val viewModel = prepayViewModel()
        mountWithTwoMinutes(viewModel)

        sleepPastDeadlineAndReturnTo(Lifecycle.State.RESUMED)
        compose.waitForIdle()

        count("Te quedan", substring = true).assertCountEquals(0)
        count("Te queda ", substring = true).assertCountEquals(0)
        count("Se acabó el tiempo para pagar").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(0)
        assertNothingToPayWith()
        assertEquals(PrepayCountdown.Expired, viewModel.state.value.countdown)
        assertEquals(SendState.Idle, viewModel.state.value.send)
    }

    /**
     * Visible pero sin foco: en pantalla dividida con Yape al lado (Android 8–9), o durante la transición de regreso
     * desde otra pantalla, la pantalla llega a STARTED sin pasar a RESUMED. Los minutos de antes tampoco pueden quedar
     * a la vista. (`ActivityScenario.moveToState(STARTED)` desde CREATED pasa por RESUMED y no lo prueba: por eso el
     * ciclo de vida de la pantalla se mueve a mano.)
     */
    @Test
    fun `C1-002 visible sin foco tras vencer el plazo dormido la pantalla dice que vencio sin tocar Enviar`() {
        val viewModel = prepayViewModel()
        val screen = ScreenLifecycle()
        mountWithTwoMinutes(viewModel, screen)

        screen.registry.currentState = Lifecycle.State.CREATED
        nanos += SLEPT_NANOS
        screen.registry.currentState = Lifecycle.State.STARTED
        compose.waitForIdle()
        assertEquals(Lifecycle.State.STARTED, screen.lifecycle.currentState)

        count("Te quedan", substring = true).assertCountEquals(0)
        count("Te queda ", substring = true).assertCountEquals(0)
        count("Se acabó el tiempo para pagar").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(0)
        assertNothingToPayWith()
        assertEquals(PrepayCountdown.Expired, viewModel.state.value.countdown)
        assertEquals(SendState.Idle, viewModel.state.value.send)
    }

    private fun mountCancelled(copy: CancelCopy) {
        val order =
            awaitingPayment(CurrentWait(WaitKind.Payment, PAYMENT_TOTAL_MINUTES, 0, nanos)).copy(
                phase = OrderPhase.Cancelled("prepay_timeout"),
                headline = OrderHeadline.Cancelled(copy, mayHavePaid = true),
                awaitingPrepayment = false,
                currentWait = null,
            )
        compose.setContent {
            TindivoTheme {
                OrderDetailScreen(state = OrderDetailUiState.Loaded(order), onRetry = {}, onOpenLink = {}, onBack = {})
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun `cancelado por no pagar a tiempo, a quien ya pago se le dice que escriba`() {
        mountCancelled(CancelCopy.PrepayTimeout)
        count("Si ya pagaste, escríbenos").assertCountEquals(1)
        count("Ayuda con este pedido").assertCountEquals(0)
    }

    @Test
    fun `cancelado por otro motivo la ayuda sigue siendo la de siempre`() {
        mountCancelled(CancelCopy.BusinessCancelled)
        count("Si ya pagaste, escríbenos").assertCountEquals(0)
        count("Ayuda con este pedido").assertCountEquals(1)
    }

    /** El plazo vence con la pantalla a la vista. */
    private fun expire(viewModel: PrepayViewModel) {
        nanos += SLEPT_NANOS
        compose.runOnUiThread { viewModel.onForeground() }
        compose.waitForIdle()
    }

    /**
     * C1-007: el plazo vence mientras la captura sube, el servidor ya canceló el pedido y responde 409. El detalle
     * todavía es el de antes, y aun así ni la cabecera ni la sección vuelven a mandar pagar.
     */
    @Test
    fun `C1-007 un 409 con el plazo vencido durante el envio no vuelve a ordenar pagar`() {
        val gates = StepGates().apply { hold("confirm") }
        val gateway = FakePrepayGateway(gates)
        gateway.confirmResults +=
            ApiResult.Failure(
                AppError.Known(ApiErrorCode.InvalidStateTransition, 409, "El pedido ya no espera el pago"),
            )
        val viewModel = prepayViewModel(gates, gateway)
        mountWithTwoMinutes(viewModel)
        compose.runOnUiThread {
            viewModel.onPhotoPicked("content://x/1")
            viewModel.send()
        }
        expire(viewModel)
        count("Subiendo…").assertCountEquals(1)
        assertNothingToPayWith()

        compose.runOnUiThread { gates.release("confirm") }
        compose.waitForIdle()

        assertEquals(PrepayInfoState.NotAwaiting, viewModel.state.value.info)
        count("Tu pedido ya no está esperando el pago. Estamos actualizando su estado.").assertCountEquals(1)
        assertNothingToPayWith()
    }

    /** C1-007: el QR ampliado vive en su propia ventana; al vencer también se cierra. */
    @Test
    fun `C1-007 al vencer se cierra el QR ampliado`() {
        val gateway = FakePrepayGateway(StepGates())
        val info = prepayInfo()
        gateway.infoResult =
            ApiResult.Success(
                info.copy(paymentQr = requireNotNull(info.paymentQr).copy(qrUrl = "https://ejemplo.test/qr.png")),
            )
        val viewModel = prepayViewModel(gateway = gateway)
        mountWithTwoMinutes(viewModel)
        compose.onAllNodesWithText("Ver QR")[0].performScrollTo().performClick()
        compose
            .onAllNodes(hasContentDescription("Código QR de Yape. Toca para agrandarlo."))[0]
            .performScrollTo()
            .performClick()
        compose.waitForIdle()
        count("Cerrar").assertCountEquals(1)

        expire(viewModel)

        count("Cerrar").assertCountEquals(0)
        assertNothingToPayWith()
    }

    /** C1-007 (Codex): con el plazo vencido, un detalle que sigue esperando el pago pero ya no trae plazo no lo deshace. */
    @Test
    fun `C1-007 vencido, un detalle sin plazo no vuelve a ordenar pagar`() {
        val viewModel = prepayViewModel()
        var order by mutableStateOf(awaitingPayment(CurrentWait(WaitKind.Payment, PAYMENT_TOTAL_MINUTES, 120, nanos)))
        compose.setContent { DetailWithPrepay(order, viewModel) }
        compose.waitForIdle()
        expire(viewModel)
        assertNothingToPayWith()

        order = order.copy(currentWait = null)
        compose.waitForIdle()

        count("Se acabó el tiempo para pagar").assertCountEquals(1)
        assertNothingToPayWith()

        // Otro intento (el negocio rechazó la captura): es otra vez, y lo vencido antes ya no cuenta. Pero sin saber el
        // plazo de esta vez tampoco se manda pagar (C1D-001).
        order = order.copy(proofAttempts = 1)
        compose.waitForIdle()

        count("Se acabó el tiempo para pagar").assertCountEquals(0)
        assertNothingToPayWith()

        order = order.copy(currentWait = CurrentWait(WaitKind.Payment, PAYMENT_TOTAL_MINUTES, 120, nanos))
        compose.waitForIdle()

        count("Restaurante confirmó. Paga ahora").assertCountEquals(1)
    }

    /** C1-007: vencido, la pantalla entera (cabecera y sección) deja de mandar pagar y retira la cuenta. */
    private fun assertNothingToPayWith() {
        count("Paga", substring = true).assertCountEquals(0)
        count("Ahora te toca pagar", substring = true).assertCountEquals(0)
        count("Copia el número").assertCountEquals(0)
        count("Transfiere exacto").assertCountEquals(0)
    }

    private companion object {
        const val START_NANOS = 7_000_000_000L
        const val PAYMENT_TOTAL_MINUTES = 15

        /** 200 s: más que los 120 s que quedaban. */
        const val SLEPT_NANOS = 200_000_000_000L
    }
}
