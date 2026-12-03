package com.tindivo.customer.feature.orders

import com.tindivo.core.network.AppError
import com.tindivo.customer.error.isUnauthorized as sharedIsUnauthorized

/**
 * Delegado temporal: existe solo porque [PrepayViewModel] (carril aparte, prohibido en N3) lo resuelve por estar en este
 * paquete. El resto usa `com.tindivo.customer.error.isUnauthorized`. Se borra cuando Prepay migre.
 */
internal fun AppError.isUnauthorized(): Boolean = sharedIsUnauthorized()

/**
 * Un fallo que no dice nada de los pedidos ya mostrados (sin conexión, o un error del contrato que el servidor
 * explicó): se conservan. Un [AppError.Unknown] puede ser un 200 que el cliente no supo leer, por ejemplo un importe
 * con otro tipo JSON, y se trata como un dato ilegible: lo mostrado se retira (falla cerrado).
 */
internal fun AppError.keepsShownOrders(): Boolean = this is AppError.Network || this is AppError.Known

/** Una respuesta con un importe o una fecha que no se puede leer: no se enseña a medias (falla cerrado). */
internal fun unreadableOrderError(): AppError = AppError.Unknown(code = null, detail = "invalid order data")
