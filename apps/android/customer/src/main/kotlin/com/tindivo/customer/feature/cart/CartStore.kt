package com.tindivo.customer.feature.cart

import androidx.datastore.core.DataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/** Qué pasó al reservar la bolsa para el envío de una cuenta. */
enum class ReserveResult {
    /** La bolsa es la de la huella pedida y queda reservada para la cuenta (o ya lo estaba). */
    Reserved,

    /** No hay bolsa, o ya no es la de la huella pedida. */
    Changed,

    /** La bolsa está reservada por otra cuenta: no se toca. */
    Foreign,
}

/** Qué pasó al añadir varios platos de una vez ([CartStore.addAll]). */
sealed interface AddAllResult {
    data object Added : AddAllResult

    /** La bolsa es de otro negocio: no se tocó nada. */
    data class OtherBusiness(
        val currentBusinessName: String,
    ) : AddAllResult

    /** No caben ([MAX_LINES] platos distintos): no se tocó nada. */
    data object Full : AddAllResult

    /** Alguna cantidad pasaría de [MAX_QUANTITY]: no se recorta en silencio, no se tocó nada. */
    data object Capped : AddAllResult

    /** La cuenta que pidió ya no es la vigente: no se tocó nada. */
    data object Stale : AddAllResult

    /** La bolsa está reservada por otra cuenta: no se mezcla sin que la persona acepte; no se tocó nada. */
    data class Foreign(
        val currentBusinessName: String,
    ) : AddAllResult
}

/**
 * La bolsa del cliente, guardada en el teléfono (KT-9). Cada operación es un único `updateData`: leer, cambiar y
 * escribir no se intercalan con otra. Lo guardado que no cuadra con las reglas de la bolsa se trata como «sin bolsa»
 * (ver [toCartOrNull]) y la siguiente escritura lo reemplaza.
 */
class CartStore(
    private val store: DataStore<CartSnapshot?>,
) {
    /** La bolsa vigente, o `null` si no hay ninguna. */
    val cart: Flow<Cart?> = store.data.map { it?.toCartOrNull() }

    /**
     * Añade [line] a la bolsa. Con la bolsa reservada por una cuenta distinta de [accountId] (la vigente, o `null` sin
     * sesión) no la mezcla: da [AddResult.Foreign] y no toca nada, igual que [addAll].
     */
    suspend fun add(
        businessId: String,
        businessName: String,
        line: CartLine,
        accountId: String? = null,
    ): AddResult {
        var result: AddResult? = null
        store.updateData { current ->
            val cart = current?.toCartOrNull()
            val reservation = current?.reservation
            if (cart != null && reservation != null && reservation.accountId != accountId &&
                reservation.fingerprint == cart.fingerprint()
            ) {
                result = AddResult.Foreign(cart.businessName)
                return@updateData current
            }
            val outcome = addToCart(cart, businessId, businessName, line)
            result = outcome
            when (outcome) {
                is AddResult.Added -> outcome.cart.toSnapshot()?.keepingReservationOf(current)
                is AddResult.OtherBusiness, AddResult.Full, is AddResult.Foreign -> current
            }
        }
        return checkNotNull(result)
    }

    /** Empieza una bolsa nueva con [line]: solo después de que la persona aceptó vaciar la del otro negocio. */
    suspend fun replace(
        businessId: String,
        businessName: String,
        line: CartLine,
    ) {
        store.updateData { replacedWith(businessId, businessName, line).toSnapshot() }
    }

    /**
     * Añade todas las [lines] en UNA escritura: o entran todas o la bolsa queda como estaba (no se ve a medias). Con
     * [replace] parte de una bolsa vacía (la persona aceptó dejar la bolsa vigente). Dentro de la escritura, con el
     * estado real, se comprueba que [stillValid] siga cumpliéndose (la cuenta no cambió), que la bolsa no esté
     * reservada por otra cuenta (sin [replace]), que sea del mismo negocio y que ninguna cantidad se tope en
     * [MAX_QUANTITY] (no se recorta en silencio).
     */
    suspend fun addAll(
        businessId: String,
        businessName: String,
        lines: List<CartLine>,
        replace: Boolean,
        accountId: String,
        stillValid: () -> Boolean,
    ): AddAllResult {
        var result: AddAllResult = AddAllResult.Added
        store.updateData { current ->
            val reservation = current?.reservation
            val cart: Cart? = current?.toCartOrNull()
            val foreign =
                !replace && cart != null && reservation != null && reservation.accountId != accountId &&
                    reservation.fingerprint == cart.fingerprint()
            val refused: AddAllResult? =
                when {
                    !stillValid() -> AddAllResult.Stale
                    foreign -> AddAllResult.Foreign(cart?.businessName.orEmpty())
                    else -> null
                }
            if (refused != null) {
                result = refused
                return@updateData current
            }
            var next: Cart? = if (replace) null else cart
            for (line in lines) {
                when (val outcome = addToCart(next, businessId, businessName, line)) {
                    is AddResult.Added -> {
                        if (outcome.capped) {
                            result = AddAllResult.Capped
                            return@updateData current
                        }
                        next = outcome.cart
                    }

                    is AddResult.OtherBusiness -> {
                        result = AddAllResult.OtherBusiness(outcome.currentBusinessName)
                        return@updateData current
                    }

                    AddResult.Full -> {
                        result = AddAllResult.Full
                        return@updateData current
                    }

                    // `addToCart` no mira la reserva (la mira quien llama); si algún día la devolviera, no se mezcla.
                    is AddResult.Foreign -> {
                        result = AddAllResult.Foreign(outcome.currentBusinessName)
                        return@updateData current
                    }
                }
            }
            val snapshot = next?.toSnapshot()
            if (replace) snapshot else snapshot?.keepingReservationOf(current)
        }
        return result
    }

    suspend fun setQuantity(
        signature: String,
        quantity: Int,
    ) {
        store.updateData { current ->
            current
                ?.toCartOrNull()
                ?.setQuantity(signature, quantity)
                ?.toSnapshot()
                ?.keepingReservationOf(current)
        }
    }

    /** Suma [delta] a la cantidad de la línea leyendo y escribiendo bajo la misma escritura: dos toques seguidos suman dos. */
    suspend fun changeQuantity(
        signature: String,
        delta: Int,
    ) {
        store.updateData { current ->
            current
                ?.toCartOrNull()
                ?.changeQuantity(signature, delta)
                ?.toSnapshot()
                ?.keepingReservationOf(current)
        }
    }

    suspend fun remove(signature: String) {
        store.updateData { current ->
            current
                ?.toCartOrNull()
                ?.removeLine(signature)
                ?.toSnapshot()
                ?.keepingReservationOf(current)
        }
    }

    suspend fun clear() {
        store.updateData { null }
    }

    /**
     * Vacía la bolsa solo si [stillValid] se cumple DENTRO de la escritura (con el estado real, no con uno leído antes)
     * y, con [fingerprint], solo si la vigente es la bolsa de esa huella (no una cambiada después). Devuelve si la vació.
     */
    suspend fun clearIf(
        fingerprint: String? = null,
        stillValid: () -> Boolean,
    ): Boolean {
        var cleared = false
        store.updateData { current ->
            val same = fingerprint == null || current?.toCartOrNull()?.fingerprint() == fingerprint
            if (same && stillValid()) {
                cleared = true
                null
            } else {
                current
            }
        }
        return cleared
    }

    /**
     * Reserva la bolsa de huella [fingerprint] para [accountId] justo antes de enviar su pedido. Una bolsa con la que
     * una cuenta intentó enviar no pasa a otra: no hay «liberar», porque perderla cuesta volver a llenarla y un pedido
     * duplicado cuesta dinero. Editar la bolsa CONSERVA la reserva (deshacer una edición no libera la bolsa); solo
     * [replace] y [clear] la pierden. Una reserva solo vale si su huella es la de la bolsa vigente: con otra huella (una
     * versión nueva) se sobrescribe.
     *
     * Todo ocurre en UNA escritura. [stillValid] se evalúa DENTRO de ella, con el estado real de la bolsa, para que la
     * continuación atrasada de una cuenta que ya no es la vigente no decida ni borre nada: sin vigencia, o sin bolsa
     * o con otra huella, da [ReserveResult.Changed] y no toca nada. Con una reserva ajena de esta huella da
     * [ReserveResult.Foreign] y la misma escritura VACÍA la bolsa: el descarte es esta escritura, no un paso posterior
     * que pudiera caer sobre una bolsa nueva.
     */
    suspend fun reserve(
        accountId: String,
        fingerprint: String,
        stillValid: () -> Boolean,
    ): ReserveResult {
        var result = ReserveResult.Changed
        store.updateData { current ->
            val reservation = current?.reservation
            when {
                !stillValid() || current == null || current.toCartOrNull()?.fingerprint() != fingerprint -> {
                    result = ReserveResult.Changed
                    current
                }

                reservation != null && reservation.accountId != accountId && reservation.fingerprint == fingerprint -> {
                    result = ReserveResult.Foreign
                    null
                }

                else -> {
                    result = ReserveResult.Reserved
                    current.copy(reservation = CartReservation(accountId, fingerprint))
                }
            }
        }
        return result
    }

    /**
     * Vacía la bolsa solo si la vigente es la de huella [fingerprint] Y está reservada por [accountId]: la que generó
     * el pedido de esa cuenta, no una editada después ni una idéntica que armó otra cuenta.
     */
    suspend fun consume(
        accountId: String,
        fingerprint: String,
    ) {
        store.updateData { current ->
            val own = current?.reservation?.accountId == accountId
            if (own && current?.toCartOrNull()?.fingerprint() == fingerprint) null else current
        }
    }

    /**
     * Si la bolsa vigente está reservada por una cuenta distinta de [accountId] (y la reserva es de esta versión de la
     * bolsa), la vacía y devuelve `true`. [stillValid] se evalúa dentro de la escritura: sin vigencia no toca nada y
     * devuelve `false`.
     */
    suspend fun discardForeign(
        accountId: String,
        stillValid: () -> Boolean,
    ): Boolean {
        var discarded = false
        store.updateData { current ->
            val reservation = current?.reservation
            val foreign =
                stillValid() &&
                    reservation != null &&
                    reservation.accountId != accountId &&
                    reservation.fingerprint == current?.toCartOrNull()?.fingerprint()
            if (foreign) {
                discarded = true
                null
            } else {
                current
            }
        }
        return discarded
    }
}

private fun CartSnapshot.keepingReservationOf(previous: CartSnapshot?): CartSnapshot =
    copy(reservation = previous?.reservation)
