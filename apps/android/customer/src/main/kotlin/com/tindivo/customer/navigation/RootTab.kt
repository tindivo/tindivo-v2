package com.tindivo.customer.navigation

import com.tindivo.customer.config.COURIER_IN_LAUNCH

/** Las cuatro pestañas raíz de la barra inferior. */
enum class RootTab { Home, Courier, Orders, Account }

/** El nombre de la ruta tipada de cada pestaña, escrito a mano; `RootTabsTest` lo compara con el real. */
internal fun routeNameOf(tab: RootTab): String = ROUTES.getValue(tab)

private val ROUTES =
    mapOf(
        RootTab.Home to "com.tindivo.customer.navigation.CatalogHomeRoute",
        RootTab.Courier to "com.tindivo.customer.feature.courier.CourierHomeRoute",
        RootTab.Orders to "com.tindivo.customer.feature.orders.OrdersRoute",
        RootTab.Account to "com.tindivo.customer.navigation.AccountRoute",
    )

/** Las pestañas que se ven en la barra: sin Entregas mientras esté fuera del lanzamiento ([COURIER_IN_LAUNCH]). */
fun visibleTabs(courierInLaunch: Boolean = COURIER_IN_LAUNCH): List<RootTab> =
    RootTab.entries.filter { courierInLaunch || it != RootTab.Courier }

/**
 * La pestaña a la que pertenece [route] (el patrón de la ruta tipada), o `null` si no es una raíz: ahí la barra no se
 * ve. «Mis entregas» ([courierListOnly]) es una pantalla interior, no la raíz de Entregas.
 */
fun rootTabFor(
    route: String?,
    courierListOnly: Boolean = false,
    courierInLaunch: Boolean = COURIER_IN_LAUNCH,
): RootTab? {
    if (route == null) return null
    val tab =
        ROUTES.entries
            .firstOrNull { (_, name) ->
                route == name || route.startsWith("$name?") ||
                    route.startsWith("$name/")
            }?.key
    return when {
        tab == RootTab.Courier && (courierListOnly || !courierInLaunch) -> null
        else -> tab
    }
}

/**
 * Sin sesión, «Pedidos» y «Cuenta» abren la entrada: el historial es de una cuenta, y abrirlo sin ella devolvía a la
 * persona al Inicio sin decirle por qué.
 */
fun tabNeedsSignIn(
    tab: RootTab,
    signedIn: Boolean,
): Boolean = !signedIn && (tab == RootTab.Orders || tab == RootTab.Account)

/**
 * `true` si ir de [from] a [to] es un cambio entre dos pestañas raíz distintas. Ahí no se anima: el fundido por defecto
 * de Navigation dura 700 ms y deja las dos pantallas superpuestas, lo que se siente lento y «sin contenido».
 */
fun isTabSwitch(
    from: String?,
    to: String?,
    courierInLaunch: Boolean = COURIER_IN_LAUNCH,
): Boolean {
    val a = rootTabFor(from, courierInLaunch = courierInLaunch)
    val b = rootTabFor(to, courierInLaunch = courierInLaunch)
    return a != null && b != null && a != b
}
