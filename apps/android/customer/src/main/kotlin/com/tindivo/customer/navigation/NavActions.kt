package com.tindivo.customer.navigation

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.navigation.NavHostController
import com.tindivo.customer.feature.catalog.business.BusinessRoute
import com.tindivo.customer.feature.orders.OrderDetailRoute
import com.tindivo.customer.feature.orders.OrdersRoute

/** Abre el detalle de un pedido encima de lo que haya: «atrás» vuelve ahí. Un doble toque no lo apila dos veces. */
internal fun NavHostController.openOrder(id: String) = navigate(OrderDetailRoute(id)) { launchSingleTop = true }

/** El pedido recién creado: el checkout sale de la pila y «atrás» va al Inicio. [totalChanged] solo viaja aquí. */
internal fun NavHostController.openCreatedOrder(
    id: String,
    totalChanged: Boolean,
) = navigate(OrderDetailRoute(id, totalChanged)) { orderCreatedStack() }

/**
 * «Ver mis pedidos» desde el detalle de un pedido. El detalle se quita y Pedidos queda una sola vez: si ya estaba
 * debajo (Inicio, Pedidos, Detalle), se reutiliza en vez de apilar otra y «atrás» no muestra dos veces la misma lista.
 */
internal fun NavHostController.openOrdersFromDetail() {
    navigate(OrdersRoute) {
        popUpTo<OrderDetailRoute> { inclusive = true }
        launchSingleTop = true
    }
}

/**
 * «Agregar más» desde la bolsa. Si la carta de ese negocio ya está en la pila se vuelve a ella; si no, la carta
 * REEMPLAZA a la bolsa (Inicio, Carta): así «Ver mi bolsa» desde la carta no apila una segunda bolsa encima.
 */
internal fun NavHostController.addMoreFromCart(businessId: String) {
    if (!popBackStack<BusinessRoute>(inclusive = false)) {
        navigate(BusinessRoute(businessId)) {
            popUpTo<CartRoute> { inclusive = true }
            launchSingleTop = true
        }
    }
}

/** Qué hacer con la pestaña que la persona quería abrir cuando tuvo que entrar antes. */
internal sealed interface PendingTabOutcome {
    /** Sigue en la entrada (o no hay nada pendiente): no se decide aún. */
    data object Keep : PendingTabOutcome

    /** Ya hay sesión y se volvió a una raíz: abrir esa pestaña. */
    data class Open(
        val tab: RootTab,
    ) : PendingTabOutcome

    /** Se volvió a una raíz sin sesión (salió sin entrar): la intención se olvida. */
    data object Drop : PendingTabOutcome
}

/**
 * La decisión pura de [rememberTabSelect]: [onRoot] es que la pantalla de arriba es una pestaña raíz (la entrada ya
 * se cerró). Entrar desde una pestaña devuelve a la persona a donde quiso ir, no al Inicio.
 */
internal fun pendingTabOutcome(
    pending: RootTab?,
    onRoot: Boolean,
    signedIn: Boolean,
): PendingTabOutcome =
    when {
        pending == null || !onRoot -> PendingTabOutcome.Keep
        signedIn -> PendingTabOutcome.Open(pending)
        else -> PendingTabOutcome.Drop
    }

/**
 * El toque de la barra de pestañas. Sin sesión, «Pedidos» y «Cuenta» abren la entrada y se apunta la pestaña
 * querida; al volver a una raíz con sesión, se abre. Si la persona sale sin entrar, no se abre nada.
 */
@Composable
internal fun rememberTabSelect(
    navController: NavHostController,
    tab: RootTab?,
    signedIn: Boolean,
): (RootTab) -> Unit {
    var pending by rememberSaveable { mutableStateOf<RootTab?>(null) }
    // Solo cambia con la pantalla de arriba o la sesión: apuntar la pestaña no relanza esto, que sería adelantarse.
    LaunchedEffect(tab, signedIn) {
        when (val outcome = pendingTabOutcome(pending, onRoot = tab != null, signedIn = signedIn)) {
            PendingTabOutcome.Keep -> {
                Unit
            }

            PendingTabOutcome.Drop -> {
                pending = null
            }

            is PendingTabOutcome.Open -> {
                pending = null
                navController.openTab(outcome.tab, signedIn)
            }
        }
    }
    return remember(navController, signedIn) {
        { selected ->
            pending = if (tabNeedsSignIn(selected, signedIn)) selected else null
            navController.openTab(selected, signedIn)
        }
    }
}
