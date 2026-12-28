package com.tindivo.customer.feature.checkout

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.customer.R
import kotlinx.coroutines.launch

@Composable
fun CheckoutDestination(
    actions: CheckoutActions,
    profileCompleted: Boolean = false,
    onProfileCompletedHandled: () -> Unit = {},
    viewModel: CheckoutViewModel = hiltViewModel(),
    sessionSignedIn: (() -> Boolean)? = null,
) {
    val state = viewModel.state.collectAsStateWithLifecycle().value
    // Volvió de la pantalla «Completa tu perfil» con el perfil ya creado (se llega a ella al entrar con una cuenta
    // nueva desde el checkout): se vuelve a cargar. Desde el propio checkout el perfil se completa en una hoja.
    LaunchedEffect(profileCompleted) {
        if (profileCompleted) {
            viewModel.retryLoad()
            onProfileCompletedHandled()
        }
    }
    LifecycleResumeEffect(viewModel) {
        viewModel.onReturn()
        onPauseOrDispose { }
    }
    CheckoutScreen(
        state = state,
        actions = actions,
        form = CheckoutFormActions.of(viewModel),
        sessionSignedIn = sessionSignedIn ?: hiltViewModel<CheckoutSessionViewModel>()::isSignedIn,
    )
}

@Composable
fun CheckoutScreen(
    state: CheckoutUiState,
    actions: CheckoutActions,
    form: CheckoutFormActions,
    sessionSignedIn: () -> Boolean,
) {
    // Una vez por pedido: la navegación reemplaza el checkout para que «atrás» no vuelva a una bolsa vacía.
    LaunchedEffect(state.createdOrderId) {
        state.createdOrderId?.let { actions.onOrderOpened(it, state.bornWithTotal != null) }
    }
    LaunchedEffect(state.blockingOrder) {
        val order = state.blockingOrder
        // Primero se da por atendido: al volver atrás desde el pedido no se abre otra vez solo.
        if (order is BlockingOrder.Found || order == BlockingOrder.NotFound) form.onBlockingOrderHandled()
        if (order is BlockingOrder.Found) actions.onOpenOrder(order.orderId)
        if (order == BlockingOrder.NotFound) actions.onOpenOrders()
    }
    // Cada apertura de una hoja lleva su número: es la clave del ViewModel de la hoja, así que reabrirla no hereda el
    // estado de la vez anterior. Sobrevive a girar la pantalla, igual que el ViewModel de la hoja abierta.
    var openings by rememberSaveable { mutableIntStateOf(0) }
    val openSheet: (CheckoutSheet) -> Unit = { sheet ->
        openings++
        form.sheets.onOpen(sheet)
    }
    // Sin sesión no hay pantalla propia: SignInHandoff abre Entrar; mientras tanto se ve el marco de carga.
    SignInHandoff(
        signedOut = state.phase == CheckoutPhase.SignInRequired,
        sessionSignedIn = sessionSignedIn,
        actions = actions,
    )
    when (state.phase) {
        CheckoutPhase.Loading, CheckoutPhase.SignInRequired -> LoadingFrame(actions.onBack)
        CheckoutPhase.Opening -> CheckoutFrame(actions.onBack) { Text(stringResource(R.string.checkout_opening)) }
        CheckoutPhase.LoadFailed -> LoadFailedView(actions, form.onRetryLoad)
        CheckoutPhase.ProfileRequired -> ProfileRequiredView(actions) { openSheet(CheckoutSheet.CompleteProfile) }
        CheckoutPhase.EmptyBag -> EmptyBagView(actions)
        CheckoutPhase.Blocked -> BlockedView(state, actions, onFindOrder = form.onFindBlockingOrder)
        CheckoutPhase.Reconcile -> ReconcileView(state, actions, form)
        CheckoutPhase.Form -> CheckoutForm(state, actions, form, openSheet)
    }
    CheckoutSheetHost(state = state, actions = form.sheets, openSheet = openSheet, opening = openings)
}

/**
 * Sin sesión, «Continuar» lleva directo a Entrar (sin pantalla intermedia). La primera vez que el checkout se ve sin
 * sesión abre Entrar UNA sola vez; si se vuelve de Entrar y sigue sin sesión, la persona dijo «atrás»: se regresa a la
 * bolsa, que conserva sus líneas. La marca sobrevive a que la pantalla salga de la composición mientras Entrar está
 * encima; se borra en cuanto la fase deja de ser «sin sesión», para que una salida posterior vuelva a abrir Entrar.
 */
@Composable
internal fun SignInHandoff(
    signedOut: Boolean,
    sessionSignedIn: () -> Boolean,
    actions: CheckoutActions,
) {
    var opened by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(signedOut) {
        if (!signedOut) {
            opened = false
        } else if (opened) {
            // Volvió de Entrar. «Atrás» solo si el inicio de sesión NO ocurrió: la sesión se lee ahora, no de la fase,
            // que se actualiza un instante después de que la sesión exista.
            if (!sessionSignedIn()) actions.onBack()
        } else {
            opened = true
            actions.onSignIn()
        }
    }
}

@Composable
private fun LoadingFrame(onBack: () -> Unit) {
    CheckoutFrame(onBack) { Text(stringResource(R.string.checkout_loading)) }
}

/** Marco con barra superior y contenido centrado, para los estados que no son el formulario. */
@Composable
internal fun CheckoutFrame(
    onBack: () -> Unit,
    content: @Composable () -> Unit,
) {
    Scaffold(topBar = { CheckoutTopBar(subtitle = null, onBack = onBack) }) { padding ->
        Column(
            modifier = Modifier.fillMaxSize().padding(padding).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            content()
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CheckoutTopBar(
    subtitle: String?,
    onBack: () -> Unit,
) {
    TopAppBar(
        colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
        title = {
            Column {
                Text(
                    text = stringResource(R.string.checkout_title),
                    style = MaterialTheme.typography.titleLarge,
                    modifier = Modifier.semantics { heading() },
                )
                subtitle?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        },
        navigationIcon = {
            Surface(
                onClick = onBack,
                shape = CircleShape,
                color = MaterialTheme.colorScheme.surfaceContainerLowest,
                shadowElevation = 2.dp,
                modifier = Modifier.padding(start = 8.dp).size(48.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(TindivoIcons.ArrowBack, contentDescription = stringResource(R.string.business_back))
                }
            }
        },
    )
}

@Composable
private fun CheckoutForm(
    state: CheckoutUiState,
    actions: CheckoutActions,
    form: CheckoutFormActions,
    openSheet: (CheckoutSheet) -> Unit,
) {
    val minutes = state.etaMin
    val maxMinutes = state.etaMax
    val eta =
        if (!state.isPickup && minutes != null && maxMinutes != null) {
            stringResource(R.string.checkout_eta, minutes, maxMinutes)
        } else {
            null
        }
    val subtitle = listOfNotNull(state.businessName.takeIf { it.isNotBlank() }, eta).joinToString(" · ")
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val paymentFocus = remember { FocusRequester() }
    val confirm = rememberConfirmWithLocation(state, form.onConfirm)
    Scaffold(
        topBar = { CheckoutTopBar(subtitle = subtitle.takeIf { it.isNotEmpty() }, onBack = actions.onBack) },
        bottomBar = {
            CheckoutBottomBar(
                state = state,
                form = form,
                confirm = confirm,
                openSheet = openSheet,
                goToPayment = {
                    scope.launch {
                        checkoutItemIndex(PAYMENT_ITEM_KEY)?.let { listState.animateScrollToItem(it) }
                        // TalkBack sigue el foco: sin esto se quedaba en el botón de la barra de abajo.
                        runCatching { paymentFocus.requestFocus() }
                    }
                },
            )
        },
    ) { padding ->
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding =
                PaddingValues(
                    start = 16.dp,
                    end = 16.dp,
                    top = padding.calculateTopPadding() + 8.dp,
                    bottom = padding.calculateBottomPadding() + 16.dp,
                ),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            bagSection(state, actions.onBack)
            deliverySection(state, form, openSheet)
            val explainLocation = confirm.reason == LocationReason.PayDependsOnIt
            paymentSection(state, form, paymentFocus, explainLocation)
            totalsSection(state)
        }
    }
}
