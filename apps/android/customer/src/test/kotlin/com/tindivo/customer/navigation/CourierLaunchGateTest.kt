package com.tindivo.customer.navigation

import androidx.compose.material3.Text
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.navigation.NavGraph
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.tindivo.customer.feature.courier.CourierDetailNav
import com.tindivo.customer.feature.courier.CourierDetailRoute
import com.tindivo.customer.feature.courier.CourierHomeActions
import com.tindivo.customer.feature.courier.CourierHomeRoute
import com.tindivo.customer.feature.courier.CourierRequestRoute
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * C2-001: con Entregas fuera del lanzamiento, ningún camino de la navegación llega al formulario de solicitud: ni
 * «Volver a pedir» / «Pedir otra entrega» del seguimiento, ni el botón de la portada, ni una pila restaurada con la
 * solicitud encima. El seguimiento de una entrega propia sigue abriéndose. Con Entregas encendida, todo como hoy.
 * Las pantallas son vacías: se mide la pila y lo que se ofrece, con la función REAL `courierDestinations`.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class CourierLaunchGateTest {
    @get:Rule
    val compose = createComposeRule()

    private lateinit var nav: NavHostController
    private var detailNav: CourierDetailNav? = null
    private var homeActions: CourierHomeActions? = null

    private val screens =
        CourierScreens(
            home = { _, actions ->
                homeActions = actions
                Text("portada")
            },
            request = { _, _, _ -> Text(FORM) },
            detail = { nav ->
                detailNav = nav
                Text("seguimiento")
            },
        )

    private var inLaunch = false

    @androidx.compose.runtime.Composable
    private fun Graph() {
        nav = rememberNavController()
        NavHost(navController = nav, startDestination = CatalogHomeRoute) {
            composable<CatalogHomeRoute> { Text("inicio") }
            courierDestinations(nav, courierInLaunch = inLaunch, screens = screens)
        }
    }

    private fun show() {
        compose.setContent { Graph() }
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

    private fun offers(action: (() -> Unit)?): Boolean = action != null

    private fun formCount() = compose.onAllNodesWithText(FORM)

    @Test
    fun `C2-001 apagada, entrar al destino de solicitud no abre el formulario y vuelve atras`() {
        show()

        act { nav.navigate(CourierRequestRoute) { launchSingleTop = true } }

        formCount().assertCountEquals(0)
        assertEquals(listOf("CatalogHomeRoute"), stack())
    }

    @Test
    fun `C2-001 apagada, el seguimiento de una entrega propia se abre pero no ofrece volver a pedir`() {
        show()

        act { nav.navigate(CourierDetailRoute("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01", "ABCD2345", "user-1")) }

        compose.onAllNodesWithText("seguimiento").assertCountEquals(1)
        assertFalse(offers(detailNav?.onRequestAgain))
        formCount().assertCountEquals(0)
    }

    @Test
    fun `C2-001 apagada, la portada de Mis entregas no ofrece pedir`() {
        show()

        act { nav.navigate(CourierHomeRoute(listOnly = true)) }

        compose.onAllNodesWithText("portada").assertCountEquals(1)
        assertFalse(offers(homeActions?.onRequest))
    }

    @Test
    fun `C2-001 apagada, una pila restaurada con la solicitud encima no deja el formulario`() {
        // Una versión anterior, con Entregas encendida, dejó la solicitud abierta.
        inLaunch = true
        val restoration = StateRestorationTester(compose)
        restoration.setContent { Graph() }
        compose.waitForIdle()
        act { nav.navigate(CourierRequestRoute) { launchSingleTop = true } }
        formCount().assertCountEquals(1)

        inLaunch = false
        restoration.emulateSavedInstanceStateRestore()
        compose.waitForIdle()

        formCount().assertCountEquals(0)
        assertEquals(listOf("CatalogHomeRoute"), stack())
    }

    @Test
    fun `encendida, volver a pedir y la portada llevan al formulario como hoy`() {
        inLaunch = true
        show()

        act { nav.navigate(CourierDetailRoute("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01", "ABCD2345", "user-1")) }
        val again = detailNav?.onRequestAgain
        assertTrue(offers(again))
        act { again?.invoke() }

        formCount().assertCountEquals(1)
        assertEquals(listOf("CatalogHomeRoute", "CourierRequestRoute"), stack())

        act { nav.navigate(CourierHomeRoute(listOnly = false)) }
        assertTrue(offers(homeActions?.onRequest))
    }

    private companion object {
        const val FORM = "formulario"
    }
}
