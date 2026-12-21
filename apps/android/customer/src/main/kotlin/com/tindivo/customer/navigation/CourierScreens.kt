package com.tindivo.customer.navigation

import androidx.compose.runtime.Composable
import com.tindivo.customer.feature.courier.CourierDetailDestination
import com.tindivo.customer.feature.courier.CourierDetailNav
import com.tindivo.customer.feature.courier.CourierHomeActions
import com.tindivo.customer.feature.courier.CourierHomeDestination
import com.tindivo.customer.feature.courier.CourierRequestDestination
import com.tindivo.customer.feature.courier.CourierRequestNav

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
