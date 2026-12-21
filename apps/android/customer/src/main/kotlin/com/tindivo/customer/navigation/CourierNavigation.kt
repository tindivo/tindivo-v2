package com.tindivo.customer.navigation

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import com.tindivo.customer.config.COURIER_IN_LAUNCH
import com.tindivo.customer.feature.courier.CourierDetailDestination
import com.tindivo.customer.feature.courier.CourierDetailNav
import com.tindivo.customer.feature.courier.CourierDetailRoute
import com.tindivo.customer.feature.courier.CourierHomeActions
import com.tindivo.customer.feature.courier.CourierHomeDestination
import com.tindivo.customer.feature.courier.CourierHomeRoute
import com.tindivo.customer.feature.courier.CourierRequestDestination
import com.tindivo.customer.feature.courier.CourierRequestNav
import com.tindivo.customer.feature.courier.CourierRequestRoute
import com.tindivo.customer.feature.profile.PROFILE_COMPLETED_KEY

/**
 * Las tres pantallas de Entregas. En la app son las de verdad (con Hilt); una prueba de navegación las cambia por
 * pantallas vacías para medir la pila y lo que se ofrece, no el contenido.
 */
internal class CourierScreens(
    val home: @Composable (listOnly: Boolean, actions: CourierHomeActions) -> Unit = { listOnly, actions ->
        CourierHomeDestination(listOnly = listOnly, actions = actions)
    },
    val request: @Composable (nav: CourierRequestNav, profileCompleted: Boolean, onHandled: () -> Unit) -> Unit =
        { nav, profileCompleted, onHandled ->
            CourierRequestDestination(
                nav = nav,
                profileCompleted = profileCompleted,
                onProfileCompletedHandled = onHandled,
            )
        },
    val detail: @Composable (nav: CourierDetailNav) -> Unit = { nav -> CourierDetailDestination(nav = nav) },
)

/**
 * Tindivo Entregas: la portada (estado del servicio y «Mis entregas»), la solicitud y el seguimiento. El 426 lo
 * resuelve [AppNavHost] para toda la app: los ViewModels de Entregas lo avisan a `ConfigService`.
 *
 * Con Entregas fuera del lanzamiento ([courierInLaunch] en `false`) ningún camino crea una solicitud: la portada no
 * ofrece pedir, el seguimiento no ofrece «Volver a pedir» y el destino de la solicitud, si se llega a él (un enlace o
 * una pila restaurada de una versión que lo tenía encendido), no pinta el formulario y sale de la pila. El seguimiento
 * de una entrega propia y «Mis entregas» siguen abriéndose.
 */
internal fun NavGraphBuilder.courierDestinations(
    navController: NavHostController,
    courierInLaunch: Boolean = COURIER_IN_LAUNCH,
    screens: CourierScreens = CourierScreens(),
) {
    composable<CourierHomeRoute> { entry ->
        screens.home(
            entry.toRoute<CourierHomeRoute>().listOnly,
            CourierHomeActions(
                onBack = { navController.popBackStack() },
                onRequest =
                    if (courierInLaunch) {
                        { navController.navigate(CourierRequestRoute) { launchSingleTop = true } }
                    } else {
                        null
                    },
                onSignIn = { navController.navigate(SignInRoute) { launchSingleTop = true } },
                onOpen = { card, accountId ->
                    navController.navigate(CourierDetailRoute(card.id.toString(), card.shortId, accountId)) {
                        launchSingleTop = true
                    }
                },
            ),
        )
    }
    composable<CourierRequestRoute> { entry ->
        if (!courierInLaunch) {
            LaunchedEffect(entry) { navController.popBackStack<CourierRequestRoute>(inclusive = true) }
            return@composable
        }
        val profileCompleted =
            entry.savedStateHandle
                .getStateFlow(PROFILE_COMPLETED_KEY, false)
                .collectAsStateWithLifecycle()
                .value
        screens.request(
            CourierRequestNav(
                onBack = { navController.popBackStack() },
                onSignIn = { navController.navigate(SignInRoute) { launchSingleTop = true } },
                // La entrega existe: la solicitud sale de la pila para que «atrás» no vuelva a un formulario enviado.
                onCreated = { created, accountId ->
                    navController.navigate(CourierDetailRoute(created.id.toString(), created.shortId, accountId)) {
                        popUpTo<CourierRequestRoute> { inclusive = true }
                        launchSingleTop = true
                    }
                },
                onOpenMine = {
                    navController.navigate(CourierHomeRoute(listOnly = true)) { launchSingleTop = true }
                },
            ),
            profileCompleted,
        ) { entry.savedStateHandle[PROFILE_COMPLETED_KEY] = false }
    }
    composable<CourierDetailRoute> {
        screens.detail(
            CourierDetailNav(
                onBack = { navController.popBackStack() },
                onRequestAgain =
                    if (courierInLaunch) {
                        {
                            navController.navigate(CourierRequestRoute) {
                                popUpTo<CourierDetailRoute> { inclusive = true }
                                launchSingleTop = true
                            }
                        }
                    } else {
                        null
                    },
            ),
        )
    }
}
