package com.tindivo.customer.feature.orders

import kotlinx.serialization.Serializable

/** El historial de pedidos del cliente. Se llega desde la cuenta: hace falta sesión. */
@Serializable
data object OrdersRoute

/**
 * El seguimiento de un pedido. [id] es el uuid del pedido y [totalChanged], que se abre recién creado y nació con otro
 * total: solo lo dice el checkout, así que reabrirlo después ya no avisa. `OrderDetailViewModel` los lee por su nombre.
 */
@Serializable
data class OrderDetailRoute(
    val id: String,
    val totalChanged: Boolean = false,
)
