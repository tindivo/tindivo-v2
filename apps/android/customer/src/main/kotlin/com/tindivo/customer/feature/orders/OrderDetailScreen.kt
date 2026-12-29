package com.tindivo.customer.feature.orders

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.core.designsystem.ErrorState
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoNotice
import com.tindivo.core.designsystem.TindivoPrimaryButton
import com.tindivo.core.designsystem.TindivoRowDivider
import com.tindivo.core.designsystem.TindivoSecondaryButton
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.core.designsystem.TindivoTopBar
import com.tindivo.customer.R
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.push.NotificationsEffects
import com.tindivo.customer.push.NotificationsOffBanner
import com.tindivo.customer.push.NotificationsViewModel
import com.tindivo.customer.push.PushOfferSheet
import com.tindivo.customer.support.CustomerNameViewModel
import com.tindivo.customer.support.SUPPORT_FALLBACK_WHATSAPP
import com.tindivo.customer.support.SupportViewModel
import com.tindivo.customer.support.orderHelpLink
import com.tindivo.customer.support.rememberLinkOpener
import java.util.UUID

/** Une el ViewModel con la pantalla; es lo único de este archivo que conoce Hilt. */
@Composable
internal fun OrderDetailDestination(
    onBack: () -> Unit,
    canRate: (UUID) -> Boolean = { false },
    onRate: () -> Unit = {},
    onBackToMenu: () -> Unit = onBack,
    onOpenOrders: () -> Unit = onBack,
    onSignIn: () -> Unit = onBack,
    onOpenAccount: () -> Unit = onBack,
    viewModel: OrderDetailViewModel = hiltViewModel(),
    prepayViewModel: PrepayViewModel = hiltViewModel(),
    cancelViewModel: CancelOrderViewModel = hiltViewModel(),
    supportViewModel: SupportViewModel = hiltViewModel(),
    notifications: NotificationsViewModel = hiltViewModel(),
    nameViewModel: CustomerNameViewModel = hiltViewModel(),
) {
    val state = viewModel.state.collectAsStateWithLifecycle().value
    val push = notifications.state.collectAsStateWithLifecycle().value
    NotificationsEffects(notifications)
    // El primer pedido vivo que se abre, en cualquier estado vivo, ofrece los avisos, una sola vez (CUS-NOT-001). Sin
    // un pedido vivo a la vista (terminado, desconocido, ajeno o sin sesión) la hoja se retira.
    val orderStatus = (state as? OrderDetailUiState.Loaded)?.order?.status.orEmpty()
    LaunchedEffect(orderStatus) { notifications.onOrderStatus(orderStatus) }
    PushOfferSheet(visible = push.sheetVisible, onAccept = notifications::accept, onDecline = notifications::decline)
    PaymentWaitEffect((state as? OrderDetailUiState.Loaded)?.order, prepayViewModel::onPaymentWait)
    val prepay = prepayViewModel.state.collectAsStateWithLifecycle().value
    val cancel = cancelViewModel.state.collectAsStateWithLifecycle().value
    val supportNumber = supportViewModel.number.collectAsStateWithLifecycle().value
    val customerName = nameViewModel.name.collectAsStateWithLifecycle().value
    val openLink = rememberLinkOpener()
    // «Entrar con otra cuenta»: al cerrarse la sesión se va a entrar; en cualquier otro cierre, se vuelve atrás.
    var switching by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(state) {
        if (state is OrderDetailUiState.LoggedOut) {
            if (switching) onSignIn() else onBack()
        }
    }
    // El comprobante llegó, o el servidor dijo que el pedido cambió: el detalle se vuelve a consultar.
    LaunchedEffect(prepay.refreshRequests) {
        if (prepay.refreshRequests > 0) viewModel.retry()
    }
    // Se canceló, o el servidor dijo que ya no se podía (o no se sabe): el detalle se vuelve a consultar.
    LaunchedEffect(cancel.refreshRequests) {
        if (cancel.refreshRequests > 0) viewModel.retry()
    }
    OrderDetailScreen(
        state = state,
        onRetry = viewModel::retry,
        // El enlace es el de soporte (sin el teléfono del motorizado): no se registra en ningún log. Si el aparato no
        // puede abrirlo, no pasa nada.
        onOpenLink = openLink,
        onBack = onBack,
        canRate = canRate,
        onRate = onRate,
        prepay = prepay,
        prepayActions =
            PrepayActions(
                load = prepayViewModel::load,
                retryInfo = prepayViewModel::load,
                onPhotoPicked = prepayViewModel::onPhotoPicked,
                send = prepayViewModel::send,
                notPaidYet = prepayViewModel::onNotPaidYet,
                onForeground = prepayViewModel::onForeground,
            ),
        cancel =
            CancelSection(
                state = cancel,
                actions =
                    CancelActions(
                        askToConfirm = cancelViewModel::askToConfirm,
                        dismiss = cancelViewModel::dismiss,
                        confirm = cancelViewModel::confirm,
                    ),
            ),
        supportNumber = supportNumber,
        customerName = customerName,
        onBackToMenu = onBackToMenu,
        // La cuenta del plazo usa el mismo reloj con el que el ViewModel ancla cada lectura.
        nanoClock = viewModel.nanoClock::nanos,
        onOpenOrders = onOpenOrders,
        totalChanged = viewModel.totalChanged,
        onSwitchAccount = {
            switching = true
            viewModel.switchAccount()
        },
        notificationsBanner = {
            NotificationsOffBanner(
                exit = push.banner,
                onOpenSettings = notifications::openSettings,
                onOpenAccount = onOpenAccount,
            )
        },
    )
}

/**
 * El plazo de pago lo manda el detalle (`currentWait`) y se refresca con cada lectura; sin él, no hay cuenta. Va con el
 * turno del pedido, que dice si un plazo vencido de antes sigue valiendo. Sin [order] (cargando o con error) no hay
 * lectura que contar: no se avisa nada.
 */
@Composable
internal fun PaymentWaitEffect(
    order: OrderDetailUi?,
    onPaymentWait: (CurrentWait?, PaymentTurn) -> Unit,
) {
    val turn = order?.let { PaymentTurn(it.status, it.proofAttempts, it.prepaid, it.totalPaid) }
    LaunchedEffect(order?.currentWait, turn) {
        if (order != null && turn != null) onPaymentWait(order.currentWait, turn)
    }
}

@Composable
internal fun OrderDetailScreen(
    state: OrderDetailUiState,
    onRetry: () -> Unit,
    onOpenLink: (String) -> Unit,
    onBack: () -> Unit,
    canRate: (UUID) -> Boolean = { false },
    onRate: () -> Unit = {},
    prepay: PrepayUiState = PrepayUiState(),
    // Sin ViewModel de pago (vistas previas, capturas, pruebas): nada que recalcular al volver.
    prepayActions: PrepayActions = PrepayActions(onForeground = {}),
    cancel: CancelSection = CancelSection(),
    supportNumber: String = SUPPORT_FALLBACK_WHATSAPP,
    customerName: String? = null,
    onBackToMenu: () -> Unit = {},
    nanoClock: () -> Long = ::monotonicNanos,
    onOpenOrders: () -> Unit = {},
    onSwitchAccount: () -> Unit = {},
    totalChanged: Boolean = false,
    notificationsBanner: @Composable () -> Unit = {},
) {
    val scroll = rememberScrollState()
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = { OrderTopBar(state = state, onBack = onBack, scrolled = scroll.canScrollBackward) },
    ) { innerPadding ->
        Column(modifier = Modifier.fillMaxSize().padding(innerPadding).padding(horizontal = TindivoSpacing.screen)) {
            when (state) {
                OrderDetailUiState.Loading, OrderDetailUiState.LoggedOut -> {
                    OrdersLoading()
                }

                // El pedido no existe o no es de esta persona (el servidor responde igual): sin ningún dato del pedido.
                OrderDetailUiState.NotFound -> {
                    NotYourOrder(onOpenOrders = onOpenOrders, onSwitchAccount = onSwitchAccount)
                }

                is OrderDetailUiState.Failed -> {
                    ErrorState(
                        title = stringResource(state.error.messageRes()),
                        retryLabel = stringResource(R.string.orders_retry),
                        onRetry = onRetry,
                    )
                }

                is OrderDetailUiState.Loaded -> {
                    val order = state.order
                    // Solo con el pedido en curso: en uno terminado ya no hay avisos que esperar.
                    if (!order.phase.isTerminal()) notificationsBanner()
                    val supportLink = orderHelpLink(supportNumber, order.shortId, order.businessName, customerName)
                    if (order.phase is OrderPhase.Cancelled) {
                        Column(modifier = Modifier.fillMaxSize().verticalScroll(scroll)) {
                            CancelledBody(
                                order = order,
                                supportLink = supportLink,
                                onOpenLink = onOpenLink,
                                onBackToMenu = onBackToMenu,
                            )
                        }
                    } else {
                        OrderBody(
                            order = order,
                            onOpenLink = onOpenLink,
                            onRate = onRate.takeIf { order.phase is OrderPhase.Delivered && canRate(order.id) },
                            prepay = PrepayParts(prepay, prepayActions),
                            cancel = cancel,
                            supportLink = supportLink,
                            env = OrderEnv(nanoClock, totalChanged && !order.phase.isTerminal(), scroll),
                        )
                    }
                }
            }
        }
    }
}

/** La cabecera: de qué local es y el código del pedido. Sin pedido a la vista, solo «Tu pedido»: no se dice nada de él. */
@Composable
private fun OrderTopBar(
    state: OrderDetailUiState,
    onBack: () -> Unit,
    scrolled: Boolean,
) {
    val order = (state as? OrderDetailUiState.Loaded)?.order
    TindivoTopBar(
        title =
            if (order == null) {
                stringResource(R.string.order_title)
            } else {
                order.businessName ?: stringResource(R.string.order_business_fallback)
            },
        subtitle = order?.let { stringResource(R.string.order_short_id, it.shortId) },
        backLabel = stringResource(R.string.orders_back),
        onBack = onBack,
        scrolled = scrolled,
    )
}

@Composable
private fun OrderBody(
    order: OrderDetailUi,
    onOpenLink: (String) -> Unit,
    onRate: (() -> Unit)?,
    prepay: PrepayParts,
    cancel: CancelSection,
    supportLink: String?,
    env: OrderEnv,
) {
    KeepScreenOn(keepOn = !order.phase.isTerminal())
    // También con otro intento en `awaiting_payment`: si la relectura tras enviar falló y el negocio rechazó antes de la
    // siguiente lectura buena, el detalle nunca ve `validando` y solo cambia el intento. Sin esto, «Captura enviada» se
    // quedaba mientras el servidor espera otra.
    // Con el pago ya confirmado en el detalle no hay nada que pedir (C1D-002).
    val needsPrepay = order.takesPayment && !order.totalPaid
    LaunchedEffect(needsPrepay, order.proofAttempts.takeIf { order.awaitingPrepayment }) {
        if (needsPrepay) prepay.actions.load()
    }
    // Al volver a la vista la cuenta del plazo se vuelve a mirar: tras dormir el aparato, la espera no despertó y el
    // detalle puede tardar o fallar; sin esto quedaban a la vista los minutos de antes (C1-002). En STARTED también: en
    // pantalla dividida (Android 8–9) o durante la transición de regreso se ve sin llegar a RESUMED. Repetirlo al
    // reanudar no cambia nada (`onForeground` es idempotente).
    LifecycleStartEffect(prepay.actions.onForeground) {
        prepay.actions.onForeground()
        onStopOrDispose {}
    }
    LifecycleResumeEffect(prepay.actions.onForeground) {
        prepay.actions.onForeground()
        onPauseOrDispose {}
    }
    val countdown =
        prepay.state.countdown.takeIf {
            order.awaitingPrepayment && !order.totalPaid && prepay.state.send !is SendState.Sent
        }
    Column(modifier = Modifier.fillMaxSize()) {
        // Fija arriba, fuera del desplazamiento: el plazo para pagar se ve mientras se copia, se paga y se sube.
        if (countdown is PrepayCountdown.Remaining) {
            Box(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                PrepayCountdownPill(countdown = countdown)
            }
        }
        OrderScrollBody(
            order = order,
            onOpenLink = onOpenLink,
            onRate = onRate,
            prepay = prepay,
            cancel = cancel,
            supportLink = supportLink,
            env = env,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun OrderScrollBody(
    order: OrderDetailUi,
    onOpenLink: (String) -> Unit,
    onRate: (() -> Unit)?,
    prepay: PrepayParts,
    cancel: CancelSection,
    supportLink: String?,
    env: OrderEnv,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .verticalScroll(env.scroll)
                .padding(top = TindivoSpacing.tight, bottom = TindivoSpacing.section),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.section),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item)) {
            if (env.totalChanged) TotalChangedNotice(total = order.total)
            StatusCard(order = order, prepay = prepay.state, nanoClock = env.nanoClock)
            pickupSayItOf(order)?.let { PickupSayItCard(sayIt = it) }
            CancelRow(offer = order.cancel, section = cancel, supportLink = supportLink, onOpenLink = onOpenLink)
            cancel.state.problem?.let { CancelProblemText(problem = it) }
            if (onRate != null) TindivoPrimaryButton(text = stringResource(R.string.review_rate), onClick = onRate)
        }
        PaymentPart(order = order, prepay = prepay, supportLink = supportLink, onOpenLink = onOpenLink)
        OrderSummary(order = order)
        Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            SupportLink(link = supportLink, onOpenLink = onOpenLink)
        }
    }
}

/**
 * La tarjeta héroe: el dibujo, qué está pasando, cuánto falta y los pasos. Abajo, mientras el local responde, cómo se
 * eligió pagar y cuánto; con el pedido en camino, quién lo trae.
 */
@Composable
private fun StatusCard(
    order: OrderDetailUi,
    prepay: PrepayUiState,
    nanoClock: () -> Long,
) {
    TindivoCard(modifier = Modifier.fillMaxWidth()) {
        // Solo el plazo que manda el servidor: sin `currentWait` (nulo, ausente o de un tipo desconocido) no hay
        // cuenta atrás, ni se reconstruye una con datos de la app (contrato §8).
        val block = order.currentWait.takeIf { it.showsBlock() }
        orderArtOf(
            order.headline,
            block != null,
            driverAtDoor = order.driver?.atDoor == true,
        )?.let { OrderArtPanel(it) }
        Column(
            modifier = Modifier.padding(TindivoSpacing.screen),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.screen),
        ) {
            if (block != null) {
                WaitBlock(
                    wait = block,
                    copy = waitCopyOf(block.kind, order.prepaid, order.proofSent),
                    nanoClock = nanoClock,
                )
            } else {
                OrderHeadlineBlock(
                    headline = order.headline.withPrepay(prepay, paid = order.totalPaid),
                    driver = order.driver,
                )
            }
            EtaLine(order = order)
            if (order.phase is OrderPhase.Active || order.phase is OrderPhase.Delivered) {
                OrderSteps(phase = order.phase, isPickup = order.isPickup)
            }
        }
        val method = order.payMethod.takeIf { order.awaitsBusiness }
        if (method != null) {
            TindivoRowDivider()
            PayMethodRow(method = method, cash = order.cash, amount = order.total)
        }
        order.driver?.let {
            TindivoRowDivider()
            DriverRow(driver = it)
        }
    }
}

/** El pago que se hace desde aquí, o en qué quedó. */
@Composable
private fun PaymentPart(
    order: OrderDetailUi,
    prepay: PrepayParts,
    supportLink: String?,
    onOpenLink: (String) -> Unit,
) {
    if (order.takesPayment && order.totalPaid) {
        // El detalle manda: diga lo que diga `prepay-info` (vieja, en vuelo o fallida), ya no se ofrece pagar.
        PaidCard()
    } else if (order.awaitingPrepayment || (order.offersOptionalProof && prepay.state.showsOptionalCard)) {
        PrepaySection(
            state = prepay.state,
            amount = order.total,
            actions = prepay.actions,
            supportLink = supportLink,
            onOpenLink = onOpenLink,
            optionalOrder = !order.awaitingPrepayment,
        )
    } else if (prepay.state.send is SendState.Sent &&
        order.headline == OrderHeadline.Progress(OrderHero.VerifyingProof)
    ) {
        TindivoNotice(text = stringResource(R.string.prepay_sent))
    }
}

/** «No puedes abrir este pedido» (CUS-TRK-023): sin nombre, negocio, monto ni estado, con dos salidas. */
@Composable
private fun NotYourOrder(
    onOpenOrders: () -> Unit,
    onSwitchAccount: () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item, Alignment.CenterVertically),
    ) {
        Text(
            text = stringResource(R.string.order_not_yours_title),
            style = MaterialTheme.typography.headlineSmall,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(bottom = TindivoSpacing.item).semantics { heading() },
        )
        TindivoPrimaryButton(text = stringResource(R.string.order_not_yours_orders), onClick = onOpenOrders)
        TindivoSecondaryButton(text = stringResource(R.string.order_not_yours_switch), onClick = onSwitchAccount)
    }
}

/** Lo que el cuerpo necesita de fuera del pedido: el reloj monótono, si nació con otro total y su desplazamiento. */
private class OrderEnv(
    val nanoClock: () -> Long,
    val totalChanged: Boolean,
    val scroll: ScrollState,
)

/** El local todavía no acepta: cómo se eligió pagar va en la tarjeta del estado y no en el resumen. */
internal val OrderDetailUi.awaitsBusiness: Boolean
    get() = status in WAITING_STATUSES || currentWait.showsBlock()

private val WAITING_STATUSES = setOf("validando", "pending_acceptance")

/** El detalle tiene sección de pago: espera el prepago, o es un pago único con captura opcional. */
private val OrderDetailUi.takesPayment: Boolean
    get() = awaitingPrepayment || offersOptionalProof

/** La sección de pago del detalle: lo que se ve y qué hace. */
private data class PrepayParts(
    val state: PrepayUiState,
    val actions: PrepayActions,
)

@Preview(showBackground = true)
@Composable
private fun OrderDetailPreview() {
    val order =
        OrderDetailUi(
            id = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01"),
            shortId = "ABCD2345",
            businessName = "Pollería Rosa",
            phase = OrderPhase.Active(TrackingStep.OnTheWay),
            headline = OrderHeadline.Progress(OrderHero.OnTheWay),
            isPickup = false,
            lines =
                listOf(
                    OrderLineUi(
                        quantity = 2,
                        name = "Pollo",
                        note = "Sin ají",
                        lineTotal = "S/ 45.00",
                        options = listOf(OrderOptionUi("Extra", "Papas", "+S/ 2.50")),
                    ),
                ),
            deliveryFee = "S/ 3.50",
            total = "S/ 48.50",
            totalPaid = false,
            cash = CashPaymentUi("S/ 50.00", CashChange.Amount("S/ 1.50")),
            address = "Jr. Lima 123",
            reference = "Frente al parque",
            customerNotes = "Tocar el timbre",
            driver = DriverUi(name = "Luis Quispe", atDoor = false),
            appealViaSupport = false,
            payMethod = PayMethod.Cash,
            subtotal = "S/ 45.00",
        )
    TindivoTheme {
        OrderDetailScreen(
            state = OrderDetailUiState.Loaded(order),
            onRetry = {},
            onOpenLink = {},
            onBack = {},
        )
    }
}
