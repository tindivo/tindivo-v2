package com.tindivo.customer.navigation

import androidx.compose.material3.Text
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import com.tindivo.customer.feature.store.StoreDetailRoute
import com.tindivo.customer.feature.store.StoreListRoute
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * «Piezas relacionadas»: tocar otra pieza desde el detalle de una pieza apila una entrada NUEVA con su slug. Con
 * `launchSingleTop` Navigation reemplaza la de arriba (mismo destino) y conserva su ViewModel: la pantalla se queda en
 * la pieza vieja y se pierde el «atrás».
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class StoreRelatedNavigationTest {
    @get:Rule
    val composeRule = createComposeRule()

    private lateinit var nav: NavHostController

    private fun graph() {
        composeRule.setContent {
            nav = rememberNavController()
            NavHost(navController = nav, startDestination = StoreListRoute()) {
                composable<StoreListRoute> { Text("lista") }
                composable<StoreDetailRoute> { entry -> Text(entry.toRoute<StoreDetailRoute>().slug) }
            }
        }
    }

    private fun detailSlugs(): List<String> =
        nav.currentBackStack.value
            .filter { it.destination.route?.startsWith(StoreDetailRoute::class.qualifiedName.orEmpty()) == true }
            .map { it.toRoute<StoreDetailRoute>().slug }

    @Test
    fun `abrir una pieza relacionada apila otra entrada con su slug y atras vuelve a la anterior`() {
        graph()
        composeRule.runOnIdle { nav.navigate(StoreDetailRoute("a")) }
        composeRule.runOnIdle { nav.openRelatedProduct("b") }

        composeRule.runOnIdle {
            assertEquals(listOf("a", "b"), detailSlugs())
            nav.popBackStack()
        }
        composeRule.runOnIdle { assertEquals(listOf("a"), detailSlugs()) }
    }

    @Test
    fun `con launchSingleTop la pieza vieja se reemplaza y se pierde el atras (por eso no se usa)`() {
        graph()
        composeRule.runOnIdle { nav.navigate(StoreDetailRoute("a")) }
        composeRule.runOnIdle { nav.navigate(StoreDetailRoute("b")) { launchSingleTop = true } }

        composeRule.runOnIdle { assertEquals(listOf("b"), detailSlugs()) }
    }
}
