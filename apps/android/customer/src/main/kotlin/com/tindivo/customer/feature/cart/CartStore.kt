package com.tindivo.customer.feature.cart

import androidx.datastore.core.DataStore
import com.tindivo.customer.session.ForAccount
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.signedInAccount
import com.tindivo.customer.support.retryingReads
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first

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
 *
 * La bolsa repuesta con «Volver a pedir» lleva dueño ([CartSnapshot.owner]): [session] dice quién es la cuenta vigente y
 * una bolsa con otro dueño es, para quien lee o escribe, «no hay bolsa» (se lee `null`, se parte de vacío al
 * escribir y las demás operaciones no la tocan). La sesión se lee en el momento de cada lectura y de cada escritura.
 * Solo dos operaciones actúan sobre una bolsa ajena a la sesión vigente, y las dos la vacían a nombre de su dueño:
 * [purgeOwnedBy] (se borró su cuenta) y [consume] (su pedido ya se creó).
 */
class CartStore(
    private val store: DataStore<CartSnapshot?>,
    private val session: StateFlow<SessionState>,
) {
    /**
     * La bolsa, SELLADA con la cuenta con la que se calculó (la sesión que llega al `combine`, no una lectura posterior).
     * Nadie la lee sin decir para quién: [ForAccount.openFor] al entregarla. Una caché que la guarde no puede
     * entregársela a otra cuenta.
     *
     * Con el disco sin dejar leer no emite nada (quien mira sigue «cargando», o con lo último que vio) y vuelve a leer
     * solo: un fallo de lectura no es «sin bolsa» ni cierra la app ([retryingReads]).
     */
    val cart: Flow<ForAccount<Cart?>> =
        combine(store.data.retryingReads(), session) { snapshot, state ->
            val viewer = state.signedInAccount()
            ForAccount.seal(viewer, snapshot.visibleTo(viewer)?.toCartOrNull())
        }

    /**
     * La bolsa vigente para la cuenta vigente EN ESTE MOMENTO (una sola lectura, sin caché), o `null`. A diferencia de
     * [cart], si el disco no deja leer lanza: quien pregunta una vez tiene que saber que no se sabe.
     */
    suspend fun current(): Cart? {
        val snapshot = store.data.first()
        // La cuenta, después de leer y sin suspensión en medio: la vigente al entregar.
        return snapshot.visibleTo(currentAccount())?.toCartOrNull()
    }

    private fun currentAccount(): String? = session.value.signedInAccount()

    /** Hay una bolsa guardada con dueño y es de otra cuenta que la vigente: las demás operaciones no la tocan. */
    private fun CartSnapshot?.isForeign(): Boolean = this != null && visibleTo(currentAccount()) == null

    /**
     * Dentro de una escritura: [accountId] sigue siendo la cuenta vigente. Con la sesión aún sin leer no se sabe de quién
     * es el toque, así que una bolsa con dueño no se toca (podría ser la suya); una sin dueño, sí. La sesión se lee una
     * sola vez: la comprobación y lo que se escribe después usan la misma cuenta, sin hueco entre ambos.
     */
    private fun CartSnapshot?.writableBy(accountId: String?): Boolean {
        val state = session.value
        if (state is SessionState.Unknown && this?.owner != null) return false
        return state.signedInAccount() == accountId
    }

    /**
     * Añade [line] a la bolsa de [accountId], la cuenta que pidió (por defecto, la vigente al llamar). La bolsa se lee
     * con ESA cuenta y, si dentro de la escritura ya no es la vigente, no se toca nada y devuelve `null`: nunca se
     * calcula con la bolsa de otra cuenta un resultado que quien llamó sellará con la suya (CAX-004 de N6). Tampoco
     * toca una bolsa con dueño mientras la sesión no se haya leído ([writableBy]).
     *
     * Con la bolsa reservada por una cuenta distinta de [accountId] no la mezcla: da [AddResult.Foreign] y no toca
     * nada, igual que [addAll].
     */
    suspend fun add(
        businessId: String,
        businessName: String,
        line: CartLine,
        accountId: String? = currentAccount(),
    ): AddResult? {
        var result: AddResult? = null
        store.updateData { raw ->
            result = null
            if (!raw.writableBy(accountId)) return@updateData raw
            val current = raw.visibleTo(accountId)
            val cart = current?.toCartOrNull()
            val reservation = current?.reservation
            if (cart != null && reservation != null && reservation.accountId != accountId &&
                reservation.fingerprint == cart.fingerprint()
            ) {
                result = AddResult.Foreign(cart.businessName)
                return@updateData raw
            }
            val outcome = addToCart(cart, businessId, businessName, line)
            result = outcome
            when (outcome) {
                is AddResult.Added -> outcome.cart.toSnapshot()?.keepingOf(current)
                is AddResult.OtherBusiness, AddResult.Full, is AddResult.Foreign -> raw
            }
        }
        return result
    }

    /**
     * Empieza una bolsa nueva con [line]: solo después de que la persona ([accountId]) aceptó vaciar la del otro negocio.
     * Como en [add], si dentro de la escritura esa cuenta ya no es la vigente no se toca nada. Devuelve si la reemplazó.
     */
    suspend fun replace(
        businessId: String,
        businessName: String,
        line: CartLine,
        accountId: String? = currentAccount(),
    ): Boolean {
        var replaced = false
        store.updateData { raw ->
            replaced = raw.writableBy(accountId)
            if (replaced) replacedWith(businessId, businessName, line).toSnapshot() else raw
        }
        return replaced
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
        store.updateData { raw ->
            // Para quien repone, una bolsa con otro dueño no existe: se parte de vacío y se reemplaza.
            val current = raw.visibleTo(accountId)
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
                return@updateData raw
            }
            var next: Cart? = if (replace) null else cart
            for (line in lines) {
                when (val outcome = addToCart(next, businessId, businessName, line)) {
                    is AddResult.Added -> {
                        if (outcome.capped) {
                            result = AddAllResult.Capped
                            return@updateData raw
                        }
                        next = outcome.cart
                    }

                    is AddResult.OtherBusiness -> {
                        result = AddAllResult.OtherBusiness(outcome.currentBusinessName)
                        return@updateData raw
                    }

                    AddResult.Full -> {
                        result = AddAllResult.Full
                        return@updateData raw
                    }

                    // `addToCart` no mira la reserva (la mira quien llama); si algún día la devolviera, no se mezcla.
                    is AddResult.Foreign -> {
                        result = AddAllResult.Foreign(outcome.currentBusinessName)
                        return@updateData raw
                    }
                }
            }
            val snapshot = next?.toSnapshot()?.copy(owner = accountId)
            if (replace) snapshot else snapshot?.keepingReservationOf(current)
        }
        return result
    }

    /** Fija la cantidad de la línea en la bolsa de [accountId], la cuenta que lo pidió (ver [editAs]). */
    suspend fun setQuantity(
        signature: String,
        quantity: Int,
        accountId: String?,
    ) = editAs(accountId) { raw -> raw.edited { it.setQuantity(signature, quantity) } }

    /**
     * Suma [delta] a la cantidad de la línea leyendo y escribiendo bajo la misma escritura: dos toques seguidos suman dos.
     * [accountId] es la cuenta que lo pidió (ver [editAs]).
     */
    suspend fun changeQuantity(
        signature: String,
        delta: Int,
        accountId: String?,
    ) = editAs(accountId) { raw -> raw.edited { it.changeQuantity(signature, delta) } }

    /** Quita la línea de la bolsa de [accountId], la cuenta que lo pidió (ver [editAs]). */
    suspend fun remove(
        signature: String,
        accountId: String?,
    ) = editAs(accountId) { raw -> raw.edited { it.removeLine(signature) } }

    /**
     * Vacía la bolsa que [accountId] aceptó vaciar: la de huella [fingerprint], que es la que tenía a la vista. Si dentro
     * de la escritura la cuenta ya es otra, o la bolsa ya no es esa, no toca nada: una confirmación no vale para otra bolsa.
     */
    suspend fun clear(
        accountId: String?,
        fingerprint: String,
    ) = editAs(accountId) { raw -> raw.takeIf { it.toCartOrNull()?.fingerprint() != fingerprint } }

    /**
     * Cambia la bolsa a pedido de [accountId] (`null`, un invitado). El pedido puede esperar su turno para escribir y,
     * mientras tanto, entrar otra persona: por eso la cuenta la trae quien tocó, sin valor por defecto, y se comprueba
     * DENTRO de la escritura ([writableBy]). Si ya no es la vigente, o la bolsa es de otra cuenta, queda idéntica.
     */
    private suspend fun editAs(
        accountId: String?,
        change: (CartSnapshot) -> CartSnapshot?,
    ) {
        store.updateData { raw ->
            val mine = raw?.takeIf { it.writableBy(accountId) }?.visibleTo(accountId)
            if (mine == null) raw else change(mine)
        }
    }

    /**
     * Quita del archivo todo lo que es de [accountId]; es lo que usa el borrado de la cuenta, así que al terminar su
     * identificador no queda ahí. Actúa esté quien esté en el aparato: no mira la sesión ni ninguna generación.
     * - La bolsa que repuso con «Volver a pedir» ([CartSnapshot.owner]) se vacía.
     * - La bolsa sin dueño con la que intentó enviar su pedido ([CartSnapshot.reservation] con la huella vigente) también:
     *   a cualquier otra cuenta ya se le descartaría ([discardForeign]).
     * - De cualquier otra bolsa solo se quita su reserva; la bolsa se conserva.
     */
    suspend fun purgeOwnedBy(accountId: String) {
        store.updateData { current ->
            val reservation = current?.reservation?.takeIf { it.accountId == accountId }
            when {
                current?.owner == accountId -> null
                reservation == null -> current
                current.owner == null && current.toCartOrNull()?.fingerprint() == reservation.fingerprint -> null
                else -> current.copy(reservation = null)
            }
        }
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
            if (!current.isForeign() && same && stillValid()) {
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
                !stillValid() || current == null || current.isForeign() ||
                    current.toCartOrNull()?.fingerprint() != fingerprint -> {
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
     *
     * No mira la sesión vigente: el envío termina aunque la persona salga o entre otra cuenta, y el libro olvida el
     * intento justo después. Si la bolsa oculta de [accountId] se quedara, al volver podría pedir lo mismo otra vez.
     */
    suspend fun consume(
        accountId: String,
        fingerprint: String,
    ) {
        store.updateData { current ->
            val own = current.visibleTo(accountId)?.takeIf { it.reservation?.accountId == accountId }
            if (own != null && own.toCartOrNull()?.fingerprint() == fingerprint) null else current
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
                    !current.isForeign() &&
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

/** Editar la bolsa propia conserva la reserva y el dueño. */
private fun CartSnapshot.keepingOf(previous: CartSnapshot?): CartSnapshot =
    copy(reservation = previous?.reservation, owner = previous?.owner)

/** [change] sobre la bolsa guardada, conservando su reserva y su dueño. Una que no se puede leer cuenta como «sin bolsa». */
private fun CartSnapshot.edited(change: (Cart) -> Cart?): CartSnapshot? =
    toCartOrNull()?.let(change)?.toSnapshot()?.keepingOf(this)

/** Lo que [account] ve de lo guardado: la bolsa con otro dueño (o con dueño y sin cuenta) no es suya. */
private fun CartSnapshot?.visibleTo(account: String?): CartSnapshot? =
    if (this?.owner != null && owner != account) null else this
