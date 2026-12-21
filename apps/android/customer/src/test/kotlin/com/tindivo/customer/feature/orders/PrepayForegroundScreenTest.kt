package com.tindivo.customer.feature.orders

import androidx.activity.ComponentActivity
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.core.network.ClientInfo
import com.tindivo.core.network.RetryInterceptor
import com.tindivo.core.network.SystemRepository
import com.tindivo.core.network.createOkHttpClient
import com.tindivo.customer.config.ConfigService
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
 * tocar «Enviar». Al volver a primer plano desaparecen los minutos de antes y la sección dice que el plazo venció. Se
 * monta como `OrderDetailDestination` (el ViewModel de pago real, `collectAsStateWithLifecycle` y el mismo reloj
 * monótono), sin Hilt ni los demás ViewModels del detalle.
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

    private fun prepayViewModel(): PrepayViewModel {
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
        val gates = StepGates()
        return PrepayViewModel(
            SavedStateHandle(mapOf("id" to ORDER_ID.toString())),
            FakePrepayGateway(gates),
            FakeProofEncoder(gates),
            FakeSessionStore(SessionState.SignedIn(PREPAY_ACCOUNT)),
            configService,
            clock,
            PollingDelay { awaitCancellation() },
        )
    }

    private fun awaitingPayment(wait: CurrentWait) =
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
            awaitingPrepayment = true,
            status = "awaiting_payment",
            currentWait = wait,
            prepaid = true,
        )

    private fun count(
        text: String,
        substring: Boolean = false,
    ) = compose.onAllNodesWithText(text, substring = substring)

    @Test
    fun `C1-002 al volver a primer plano tras vencer el plazo dormido la pantalla dice que vencio sin tocar Enviar`() {
        val viewModel = prepayViewModel()
        val order = awaitingPayment(CurrentWait(WaitKind.Payment, PAYMENT_TOTAL_MINUTES, 120, nanos))
        compose.setContent {
            TindivoTheme {
                // Como `OrderDetailDestination`: el plazo del detalle va al ViewModel y la pantalla lee su estado.
                LaunchedEffect(order.currentWait) { viewModel.onPaymentWait(order.currentWait) }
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
        compose.waitForIdle()
        count("Te quedan 2 min").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(1)
        count("Se acabó el tiempo para pagar").assertCountEquals(0)

        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        nanos += SLEPT_NANOS
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()

        count("Te quedan", substring = true).assertCountEquals(0)
        count("Te queda ", substring = true).assertCountEquals(0)
        count("Se acabó el tiempo para pagar").assertCountEquals(1)
        count("Enviar comprobante").assertCountEquals(0)
        assertEquals(PrepayCountdown.Expired, viewModel.state.value.countdown)
        assertEquals(SendState.Idle, viewModel.state.value.send)
    }

    private companion object {
        const val START_NANOS = 7_000_000_000L
        const val PAYMENT_TOTAL_MINUTES = 15

        /** 200 s: más que los 120 s que quedaban. */
        const val SLEPT_NANOS = 200_000_000_000L
    }
}
