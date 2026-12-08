package com.tindivo.customer.navigation

import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.statusBars
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.NavOptionsBuilder
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import com.tindivo.customer.BuildConfig
import com.tindivo.customer.R
import com.tindivo.customer.feature.account.AccountDestination
import com.tindivo.customer.feature.account.AccountEntryViewModel
import com.tindivo.customer.feature.account.ProfileLink
import com.tindivo.customer.feature.addresses.ADDRESSES_CHANGED_KEY
import com.tindivo.customer.feature.addresses.AddressFormDestination
import com.tindivo.customer.feature.addresses.AddressFormRoute
import com.tindivo.customer.feature.addresses.AddressFormViewModel
import com.tindivo.customer.feature.addresses.AddressesDestination
import com.tindivo.customer.feature.addresses.AddressesRoute
import com.tindivo.customer.feature.addresses.signalAddressesChanged
import com.tindivo.customer.feature.cart.CartDestination
import com.tindivo.customer.feature.catalog.business.BusinessDestination
import com.tindivo.customer.feature.catalog.business.BusinessRoute
import com.tindivo.customer.feature.catalog.home.CatalogHomeDestination
import com.tindivo.customer.feature.checkout.CheckoutActions
import com.tindivo.customer.feature.checkout.CheckoutDestination
import com.tindivo.customer.feature.courier.CourierHomeRoute
import com.tindivo.customer.feature.deleteaccount.ACCOUNT_DELETED_KEY
import com.tindivo.customer.feature.deleteaccount.AccountDeletedNotice
import com.tindivo.customer.feature.deleteaccount.DeleteAccountDestination
import com.tindivo.customer.feature.deleteaccount.DeleteAccountRoute
import com.tindivo.customer.feature.diagnostics.DiagnosticsDestination
import com.tindivo.customer.feature.orders.OrderDetailDestination
import com.tindivo.customer.feature.orders.OrderDetailRoute
import com.tindivo.customer.feature.orders.OrdersDestination
import com.tindivo.customer.feature.orders.OrdersRoute
import com.tindivo.customer.feature.phone.PHONE_CHANGED_KEY
import com.tindivo.customer.feature.phone.PhoneVerifyDestination
import com.tindivo.customer.feature.phone.PhoneVerifyRoute
import com.tindivo.customer.feature.profile.PROFILE_COMPLETED_KEY
import com.tindivo.customer.feature.profile.ProfileRoute
import com.tindivo.customer.feature.profile.profileDestination
import com.tindivo.customer.feature.reviews.REVIEW_PROMPT_DELAY_MS
import com.tindivo.customer.feature.reviews.ReviewHost
import com.tindivo.customer.feature.reviews.rememberReviewController
import com.tindivo.customer.feature.signin.SignInDestination
import com.tindivo.customer.feature.store.StoreListRoute
import com.tindivo.customer.feature.terms.TermsGate
import com.tindivo.customer.feature.terms.TermsGateViewModel
import com.tindivo.customer.feature.update.UpdateScreen
import kotlinx.coroutines.delay
import kotlinx.serialization.Serializable

private const val NAV_FADE_MS = 120

@Serializable
data object CatalogHomeRoute

/** La bolsa del cliente: una sola, de un solo restaurante. */
@Serializable
data object CartRoute

/** Revisar y confirmar el pedido de la bolsa (D-49). */
@Serializable
data object CheckoutRoute

@Serializable
data object DiagnosticsRoute

@Serializable
data object SignInRoute

@Serializable
data object AccountRoute

@Composable
fun AppNavHost(
    appViewModel: AppViewModel = hiltViewModel(),
    deepLinkViewModel: DeepLinkViewModel = hiltViewModel(),
) {
    val navController = rememberNavController()
    val deepLink = deepLinkViewModel.navigation.collectAsStateWithLifecycle().value
    val upgradeRequired = appViewModel.upgradeRequired.collectAsStateWithLifecycle().value
    val osNoticeVisible = appViewModel.osNoticeVisible.collectAsStateWithLifecycle().value
    val termsGate: TermsGateViewModel = hiltViewModel()
    val accountEntry: AccountEntryViewModel = hiltViewModel()
    val termsRequired = termsGate.required.collectAsStateWithLifecycle().value
    val restoring = termsGate.restoring.collectAsStateWithLifecycle().value
    AppShell(
        termsRequired = termsRequired,
        upgradeRequired = upgradeRequired,
        restoring = restoring,
        gate = { TermsGate(termsGate) },
        loading = { StartupLoading() },
        // Un 426 llegue de donde llegue: solo la actualización, sin vuelta atrás (CLI-4), con o sin puerta de Términos.
        update = { UpdateScreen() },
    ) {
        Column {
            // D-58: aviso que no bloquea. Con la actualización obligatoria el ViewModel ya no lo muestra.
            if (osNoticeVisible) {
                OsNotice(onDismiss = appViewModel::dismissOsNotice)
            }
            // El aviso ya cubre la barra de estado: el contenido no la vuelve a reservar.
            val contentModifier =
                if (osNoticeVisible) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier
            // La barra inferior solo existe en las cuatro raíces; con ella a la vista, el contenido no reserva otra vez la
            // barra de gestos.
            val backStackEntry = navController.currentBackStackEntryAsState().value
            val tab =
                rootTabFor(
                    route = backStackEntry?.destination?.route,
                    courierListOnly = backStackEntry?.arguments?.getBoolean("listOnly") == true,
                )
            val signedIn = accountEntry.signedIn.collectAsStateWithLifecycle().value
            NavHost(
                navController = navController,
                startDestination = CatalogHomeRoute,
                // Entre pestañas no se anima; en el resto, un fundido corto en vez de los 700 ms por defecto.
                enterTransition = {
                    if (isTabSwitch(initialState.destination.route, targetState.destination.route)) {
                        EnterTransition.None
                    } else {
                        fadeIn(tween(NAV_FADE_MS))
                    }
                },
                exitTransition = {
                    if (isTabSwitch(initialState.destination.route, targetState.destination.route)) {
                        ExitTransition.None
                    } else {
                        fadeOut(tween(NAV_FADE_MS))
                    }
                },
                popEnterTransition = {
                    if (isTabSwitch(initialState.destination.route, targetState.destination.route)) {
                        EnterTransition.None
                    } else {
                        fadeIn(tween(NAV_FADE_MS))
                    }
                },
                popExitTransition = {
                    if (isTabSwitch(initialState.destination.route, targetState.destination.route)) {
                        ExitTransition.None
                    } else {
                        fadeOut(tween(NAV_FADE_MS))
                    }
                },
                modifier =
                    (
                        if (tab !=
                            null
                        ) {
                            contentModifier.consumeWindowInsets(WindowInsets.navigationBars)
                        } else {
                            contentModifier
                        }
                    ).weight(1f),
            ) {
                catalogGraph(navController)
                accountGraph(navController)
                addressesGraph(navController)
                ordersGraph(navController)
                if (BuildConfig.DEBUG) composable<DiagnosticsRoute> { DiagnosticsDestination() }
            }
            if (tab != null) {
                BottomTabBar(selected = tab, onSelect = { navController.openTab(it, signedIn) })
            }
        }
        // Un aviso tocado (KT-11). Solo aquí, con el NavHost armado: con la actualización obligatoria, la restauración
        // o la puerta de Términos no se abre nada y el destino espera a que la app quede navegable.
        LaunchedEffect(deepLink) {
            val target = deepLink ?: return@LaunchedEffect
            navController.openDeepLink(target)
            deepLinkViewModel.navigated()
        }
    }
}

/** La sesión guardada aún se restaura: nada de la app se arma hasta saber si la aceptación está confirmada. */
@Composable
private fun StartupLoading() {
    val description = stringResource(R.string.account_loading)
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(modifier = Modifier.semantics { contentDescription = description })
    }
}

/** Portada, negocio, bolsa y checkout. */
private fun NavGraphBuilder.catalogGraph(navController: NavHostController) {
    composable<CatalogHomeRoute> { entry ->
        // «¿Cómo estuvo tu pedido?»: sale sola si hay una reseña pendiente, pero no apenas abre la app: espera a que la
        // lista de restaurantes esté a la vista y un rato más (CUS-REV-001). Sin sesión no consulta nada.
        val review = rememberReviewController(autoPrompt = false)
        var reviewMoment by remember { mutableStateOf(false) }
        LaunchedEffect(reviewMoment) {
            if (reviewMoment) {
                delay(REVIEW_PROMPT_DELAY_MS)
                review.enableAutoPrompt()
            }
        }
        CatalogHomeDestination(
            onOpenBusiness = { id -> navController.navigate(BusinessRoute(id)) { launchSingleTop = true } },
            onOpenCart = { navController.navigate(CartRoute) { launchSingleTop = true } },
            onOpenCourier = { navController.navigate(CourierHomeRoute()) { launchSingleTop = true } },
            onOpenStore = { navController.navigate(StoreListRoute()) { launchSingleTop = true } },
            onOpenAddresses = { navController.navigate(AddressesRoute) { launchSingleTop = true } },
            onSignIn = { navController.navigate(SignInRoute) { launchSingleTop = true } },
            onReviewMoment = { loaded -> reviewMoment = loaded },
        )
        ReviewHost(review)
        AccountDeletedNotice(entry.savedStateHandle)
    }
    composable<BusinessRoute> {
        BusinessDestination(
            onBack = { navController.popBackStack() },
            onOpenCart = { navController.navigate(CartRoute) { launchSingleTop = true } },
        )
    }
    composable<CartRoute> {
        CartDestination(
            onBack = { navController.popBackStack() },
            // Si la carta de ese negocio ya está en la pila se vuelve a ella; si no, se abre.
            onAddMore = { id ->
                if (!navController.popBackStack<BusinessRoute>(inclusive = false)) {
                    navController.navigate(BusinessRoute(id)) { launchSingleTop = true }
                }
            },
            onSeeBusinesses = { navController.popBackStack<CatalogHomeRoute>(inclusive = false) },
            onCheckout = { navController.navigate(CheckoutRoute) { launchSingleTop = true } },
        )
    }
    checkoutDestination(navController)
    courierDestinations(navController)
    storeDestinations(navController)
}

/** Entrada, perfil, cuenta, borrado de cuenta y verificación del celular. */
private fun NavGraphBuilder.accountGraph(navController: NavHostController) {
    composable<SignInRoute> {
        SignInDestination(
            onBack = { navController.popBackStack() },
            // Cuenta sin perfil: el nombre reemplaza a la entrada y, al terminar, se vuelve a donde estaba.
            onNeedsProfile = {
                navController.navigate(ProfileRoute) {
                    popUpTo<SignInRoute> { inclusive = true }
                    launchSingleTop = true
                }
            },
        )
    }
    profileDestination(navController)
    composable<AccountRoute> { entry ->
        // El flujo del teléfono avisa por aquí que cambió el número; no lleva ningún dato sensible.
        val phoneChanged =
            entry.savedStateHandle
                .getStateFlow(PHONE_CHANGED_KEY, false)
                .collectAsStateWithLifecycle()
                .value
        val addressesChanged =
            entry.savedStateHandle
                .getStateFlow(ADDRESSES_CHANGED_KEY, false)
                .collectAsStateWithLifecycle()
                .value
        AccountDestination(
            onLeave = { navController.popBackStack() },
            onOpenAddresses = { navController.navigate(AddressesRoute) { launchSingleTop = true } },
            onVerifyPhone = { navController.navigate(PhoneVerifyRoute) { launchSingleTop = true } },
            phoneChanged = phoneChanged,
            onPhoneChangeHandled = { entry.savedStateHandle[PHONE_CHANGED_KEY] = false },
            profile =
                ProfileLink(
                    completed = entry.profileCompleted(),
                    onCompletedHandled = { entry.savedStateHandle[PROFILE_COMPLETED_KEY] = false },
                    onOpen = { navController.navigate(ProfileRoute) { launchSingleTop = true } },
                ),
            onDeleteAccount = { navController.navigate(DeleteAccountRoute) { launchSingleTop = true } },
            addressesChanged = addressesChanged,
            onAddressesChangeHandled = { entry.savedStateHandle[ADDRESSES_CHANGED_KEY] = false },
            onAddAddress = { navController.navigate(AddressFormRoute()) { launchSingleTop = true } },
            onEditAddress = { id -> navController.navigate(AddressFormRoute(id)) { launchSingleTop = true } },
            // Diagnóstico es una herramienta de desarrollo: en release no hay forma de llegar a ella.
            onOpenDiagnostics =
                if (BuildConfig.DEBUG) {
                    { navController.navigate(DiagnosticsRoute) { launchSingleTop = true } }
                } else {
                    null
                },
        )
    }
    composable<DeleteAccountRoute> {
        DeleteAccountDestination(
            onBack = { navController.popBackStack() },
            onDeleted = { generation ->
                // La portada es el inicio y siempre está debajo: llega a ella con «Tu cuenta fue borrada», atado
                // a la generación de la sesión de quien borró (si entra alguien, el aviso ya no sale).
                navController.popBackStack<CatalogHomeRoute>(inclusive = false)
                navController.currentBackStackEntry?.savedStateHandle?.set(ACCOUNT_DELETED_KEY, generation)
            },
            onOpenOrders = { navController.navigate(OrdersRoute) { launchSingleTop = true } },
        )
    }
    composable<PhoneVerifyRoute> {
        PhoneVerifyDestination(
            onBack = { navController.popBackStack() },
            onDone = {
                navController.previousBackStackEntry?.savedStateHandle?.set(PHONE_CHANGED_KEY, true)
                navController.popBackStack()
            },
        )
    }
}

/** Libreta de direcciones y su formulario. */
private fun NavGraphBuilder.addressesGraph(navController: NavHostController) {
    composable<AddressesRoute> { entry ->
        val changed =
            entry.savedStateHandle
                .getStateFlow(ADDRESSES_CHANGED_KEY, false)
                .collectAsStateWithLifecycle()
                .value
        AddressesDestination(
            changed = changed,
            onChangeHandled = { entry.savedStateHandle[ADDRESSES_CHANGED_KEY] = false },
            onLibraryChanged = navController::signalAddressesChanged,
            onBack = { navController.popBackStack() },
            onAdd = { navController.navigate(AddressFormRoute()) { launchSingleTop = true } },
            onEdit = { id -> navController.navigate(AddressFormRoute(id)) { launchSingleTop = true } },
        )
    }
    composable<AddressFormRoute> { entry ->
        val editingId = entry.toRoute<AddressFormRoute>().id
        AddressFormDestination(
            viewModel =
                hiltViewModel<AddressFormViewModel, AddressFormViewModel.Factory>(
                    creationCallback = { factory -> factory.create(editingId) },
                ),
            onDone = { navController.popBackStack() },
            onChanged = {
                navController.previousBackStackEntry?.savedStateHandle?.set(ADDRESSES_CHANGED_KEY, true)
            },
        )
    }
}

/** Mis pedidos y el detalle de un pedido. */
private fun NavGraphBuilder.ordersGraph(navController: NavHostController) {
    composable<OrdersRoute> {
        // CUS-REV-001: en el historial la reseña pendiente se pregunta cuando no hay un pedido activo a la vista.
        val review = rememberReviewController(autoPrompt = false)
        OrdersDestination(
            onBack = { navController.popBackStack() },
            onOpenOrder = { id -> navController.navigate(OrderDetailRoute(id)) { launchSingleTop = true } },
            onExplore = { navController.popBackStack(CatalogHomeRoute, inclusive = false) },
            onOpenCart = { navController.navigate(CartRoute) { launchSingleTop = true } },
            onReviewMoment = { open -> if (open) review.enableAutoPrompt() else review.disableAutoPrompt() },
        )
        ReviewHost(review)
    }
    composable<OrderDetailRoute> {
        OrderDetailWithReview(
            onBack = { navController.popBackStack() },
            // «Volver al menú» de un pedido cancelado: la portada siempre está debajo.
            onBackToMenu = { navController.popBackStack<CatalogHomeRoute>(inclusive = false) },
            onOpenOrders = {
                navController.navigate(OrdersRoute) { popUpTo<OrderDetailRoute> { inclusive = true } }
            },
            onSignIn = {
                navController.navigate(SignInRoute) { popUpTo<OrderDetailRoute> { inclusive = true } }
            },
            onOpenAccount = { navController.navigate(AccountRoute) { launchSingleTop = true } },
        )
    }
}

/** El checkout. Lo que falta para pedir (dirección, celular, nombre) se resuelve en hojas encima, sin salir de aquí. */
private fun NavGraphBuilder.checkoutDestination(navController: NavHostController) {
    composable<CheckoutRoute> { entry ->
        CheckoutDestination(
            profileCompleted = entry.profileCompleted(),
            onProfileCompletedHandled = { entry.savedStateHandle[PROFILE_COMPLETED_KEY] = false },
            actions =
                CheckoutActions(
                    onBack = { navController.popBackStack() },
                    // El pedido existe: el checkout y la bolsa vacía salen de la pila; «atrás» va al Inicio.
                    onOrderOpened = { id -> navController.navigate(OrderDetailRoute(id)) { orderCreatedStack() } },
                    onOpenOrders = { navController.navigate(OrdersRoute) { launchSingleTop = true } },
                    onSignIn = { navController.navigate(SignInRoute) { launchSingleTop = true } },
                    onSeeBusinesses = { navController.popBackStack<CatalogHomeRoute>(inclusive = false) },
                ),
        )
    }
}

/** Pedido recién creado: se recorta la pila hasta el Inicio (que se queda) y el detalle va encima (`seguimiento.md`). */
internal fun NavOptionsBuilder.orderCreatedStack() {
    popUpTo<CatalogHomeRoute> { inclusive = false }
    launchSingleTop = true
}

/** «Completa tu perfil» volvió a esta pantalla con el perfil creado (un booleano; nada sensible). */
@Composable
private fun NavBackStackEntry.profileCompleted(): Boolean =
    savedStateHandle.getStateFlow(PROFILE_COMPLETED_KEY, false).collectAsStateWithLifecycle().value

/** En el detalle la reseña no sale sola: «Calificar» aparece si este pedido es el pendiente. */
@Composable
private fun OrderDetailWithReview(
    onBack: () -> Unit,
    onBackToMenu: () -> Unit,
    onOpenOrders: () -> Unit,
    onSignIn: () -> Unit,
    onOpenAccount: () -> Unit,
) {
    val review = rememberReviewController(autoPrompt = false)
    OrderDetailDestination(
        onBack = onBack,
        onBackToMenu = onBackToMenu,
        onOpenOrders = onOpenOrders,
        onSignIn = onSignIn,
        onOpenAccount = onOpenAccount,
        canRate = { id -> review.state.pending?.orderId == id },
        onRate = review.openForm,
    )
    ReviewHost(review)
}

/**
 * Cambia de pestaña con la pila de Inicio por debajo (atrás sale de la app desde cualquier pestaña) y sin duplicar
 * destinos. Entregas y Pedidos recuperan la subpila en la que se dejaron (por ejemplo, el detalle de un pedido);
 * Inicio y Cuenta siempre abren su raíz. Sin sesión, «Pedidos» y «Cuenta» abren la entrada.
 */
internal fun NavHostController.openTab(
    tab: RootTab,
    signedIn: Boolean,
) {
    val needsSignIn = tabNeedsSignIn(tab, signedIn)
    val destination: Any =
        when {
            needsSignIn -> SignInRoute
            tab == RootTab.Home -> CatalogHomeRoute
            tab == RootTab.Courier -> CourierHomeRoute()
            tab == RootTab.Orders -> OrdersRoute
            else -> AccountRoute
        }
    navigate(destination) {
        popUpTo(graph.findStartDestination().id) { saveState = true }
        launchSingleTop = true
        // Inicio nunca restaura: el `popUpTo` hacia él guarda lo que quitó (Entregas, si se llegó por su tarjeta) y
        // `restoreState` lo devolvía enseguida, así que la pestaña Inicio no volvía al Inicio.
        restoreState = tab != RootTab.Account && tab != RootTab.Home && !needsSignIn
    }
}
