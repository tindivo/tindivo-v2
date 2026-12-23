package com.tindivo.customer.navigation

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.navigation.NavGraph
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import com.tindivo.customer.feature.catalog.business.BusinessRoute
import com.tindivo.customer.feature.orders.OrderDetailRoute
import com.tindivo.customer.feature.orders.OrdersRoute
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * La pila de navegación con las funciones REALES de `AppNavHost` (las que se extrajeron para poder probarlas) sobre un
 * grafo de pantallas vacías: lo que se mide es la pila, no el contenido (N1 a N4 de la auditoría del 8-dic).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class NavigationFixesTest {
    @get:Rule
    val compose = createComposeRule()

    private lateinit var nav: NavHostController
    private var signedIn by mutableStateOf(false)
    private lateinit var select: (RootTab) -> Unit

    private fun show() {
        compose.setContent {
            nav = rememberNavController()
            val entry = nav.currentBackStackEntryAsState().value
            val tab = rootTabFor(entry?.destination?.route)
            select = rememberTabSelect(nav, tab, signedIn)
            Column {
                NavHost(navController = nav, startDestination = CatalogHomeRoute) {
                    composable<CatalogHomeRoute> { Text("inicio") }
                    composable<BusinessRoute> { Text("carta") }
                    composable<CartRoute> { Text("bolsa") }
                    composable<CheckoutRoute> { Text("checkout") }
                    composable<OrdersRoute> { Text("pedidos") }
                    composable<OrderDetailRoute> { Text("detalle") }
                    composable<AccountRoute> { Text("cuenta") }
                    composable<SignInRoute> { Text("entrada") }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun act(block: () -> Unit) {
        compose.runOnUiThread(block)
        compose.waitForIdle()
    }

    private fun stack(): List<String?> =
        nav.currentBackStack.value
            .filter { it.destination.route != null && it.destination !is NavGraph }
            .map {
                it.destination.route
                    ?.substringAfterLast('.')
                    ?.substringBefore('/')
                    ?.substringBefore('?')
            }

    @Test
    fun `abrir un pedido desde el checkout o desde Pedidos lo deja encima, y atras vuelve ahi`() {
        show()
        val origins =
            listOf<Pair<String, () -> Unit>>(
                "CheckoutRoute" to { nav.navigate(CheckoutRoute) },
                "OrdersRoute" to { nav.navigate(OrdersRoute) },
            )
        for ((name, go) in origins) {
            act(go)

            act {
                nav.openOrder("p1")
                nav.openOrder("p1")
            }
            assertEquals(listOf("CatalogHomeRoute", name, "OrderDetailRoute"), stack())
            assertEquals(
                "p1",
                nav.currentBackStackEntry
                    ?.toRoute<OrderDetailRoute>()
                    ?.id,
            )

            act { nav.popBackStack() }
            assertEquals(listOf("CatalogHomeRoute", name), stack())
            act { nav.popBackStack() }
        }
    }

    @Test
    fun `CA4_1 Ver mis pedidos desde el detalle deja una sola entrada de Pedidos`() {
        show()
        act { nav.navigate(OrdersRoute) { launchSingleTop = true } }
        act { nav.navigate(OrderDetailRoute("p1")) { launchSingleTop = true } }

        act { nav.openOrdersFromDetail() }

        assertEquals(listOf("CatalogHomeRoute", "OrdersRoute"), stack())
        act { nav.popBackStack() }
        assertEquals(listOf("CatalogHomeRoute"), stack())
    }

    @Test
    fun `CA4_1 Ver mis pedidos desde un detalle sin Pedidos debajo abre Pedidos`() {
        show()
        act { nav.navigate(OrderDetailRoute("p1")) { launchSingleTop = true } }

        act { nav.openOrdersFromDetail() }

        assertEquals(listOf("CatalogHomeRoute", "OrdersRoute"), stack())
    }

    @Test
    fun `CA4_2 Agregar mas desde la bolsa y volver a la bolsa no apila dos bolsas`() {
        show()
        act { nav.navigate(CartRoute) { launchSingleTop = true } }

        act { nav.addMoreFromCart("negocio") }
        act { nav.navigate(CartRoute) { launchSingleTop = true } }

        assertEquals(listOf("CatalogHomeRoute", "BusinessRoute", "CartRoute"), stack())
    }

    @Test
    fun `CA4_2 Agregar mas con la carta ya en la pila vuelve a ella`() {
        show()
        act { nav.navigate(BusinessRoute("negocio")) { launchSingleTop = true } }
        act { nav.navigate(CartRoute) { launchSingleTop = true } }

        act { nav.addMoreFromCart("negocio") }

        assertEquals(listOf("CatalogHomeRoute", "BusinessRoute"), stack())
    }

    @Test
    fun `CA4_3 sin sesion tocar Pedidos abre la entrada y al entrar se llega a Pedidos`() {
        show()
        act { select(RootTab.Orders) }
        assertEquals(listOf("CatalogHomeRoute", "SignInRoute"), stack())

        // La persona entra: primero la sesión y después la entrada se cierra, como en la app.
        act { signedIn = true }
        act { nav.popBackStack() }

        assertEquals(listOf("CatalogHomeRoute", "OrdersRoute"), stack())
    }

    @Test
    fun `CA4_3 salir de la entrada sin entrar deja el Inicio y no abre nada despues`() {
        show()
        act { select(RootTab.Account) }

        act { nav.popBackStack() }
        assertEquals(listOf("CatalogHomeRoute"), stack())

        // Entrar más tarde por otro camino no abre la pestaña vieja.
        act { signedIn = true }
        assertEquals(listOf("CatalogHomeRoute"), stack())
    }

    @Test
    fun `CA4_4 Pedidos, Detalle, Cuenta, Inicio y Pedidos abre Pedidos con dos entradas`() {
        signedIn = true
        show()
        act { select(RootTab.Orders) }
        act { nav.navigate(OrderDetailRoute("p1")) { launchSingleTop = true } }
        act { nav.navigate(AccountRoute) { launchSingleTop = true } }
        act { select(RootTab.Home) }

        act { select(RootTab.Orders) }

        assertEquals(listOf("CatalogHomeRoute", "OrdersRoute"), stack())
    }

    @Test
    fun `una pestana nunca restaura lo que dejo debajo`() {
        signedIn = true
        show()
        act { select(RootTab.Orders) }
        act { nav.navigate(OrderDetailRoute("p1")) { launchSingleTop = true } }

        act { select(RootTab.Account) }
        act { select(RootTab.Orders) }

        assertEquals(listOf("CatalogHomeRoute", "OrdersRoute"), stack())
    }

    @Test
    fun `pendingTabOutcome solo decide al volver a una raiz`() {
        assertEquals(PendingTabOutcome.Keep, pendingTabOutcome(RootTab.Orders, onRoot = false, signedIn = true))
        assertEquals(PendingTabOutcome.Keep, pendingTabOutcome(null, onRoot = true, signedIn = true))
        assertEquals(
            PendingTabOutcome.Open(RootTab.Orders),
            pendingTabOutcome(RootTab.Orders, onRoot = true, signedIn = true),
        )
        assertEquals(PendingTabOutcome.Drop, pendingTabOutcome(RootTab.Orders, onRoot = true, signedIn = false))
    }
}
