package com.tindivo.customer.feature.catalog.business

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.customer.feature.cart.AddResult
import com.tindivo.customer.feature.cart.Cart
import com.tindivo.customer.feature.cart.CartLine
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.cart.requireAmountText
import com.tindivo.customer.session.ForAccount
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.openedFor
import com.tindivo.customer.session.signedInAccount
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException
import javax.inject.Inject

/** Lo que enseña la barra «Ver mi bolsa»: unidades y subtotal ya formateado. */
data class CartBarUi(
    val count: Int,
    val subtotal: String,
)

/**
 * La barra de la bolsa de [businessId], o `null` si no hay bolsa o es de otro negocio. El subtotal es el de la carta
 * (KT-8): se enseña, nunca se envía como importe.
 */
internal fun cartBarFor(
    cart: Cart?,
    businessId: String,
): CartBarUi? {
    if (cart == null || cart.isEmpty() || !cart.businessId.equals(businessId, ignoreCase = true)) return null
    return CartBarUi(cart.count, requireAmountText(cart.subtotal))
}

/** El resultado de pulsar «Agregar» en la ficha; la pantalla lo consume una sola vez. */
sealed interface AddOutcome {
    data class Added(
        val capped: Boolean,
    ) : AddOutcome

    /** La bolsa es de otro restaurante: la persona decide si la vacía. */
    data class OtherBusiness(
        val currentBusinessName: String,
        val newBusinessName: String,
    ) : AddOutcome

    /** La bolsa la empezó otra cuenta en este teléfono: la persona decide si la vacía y empieza una nueva. */
    data object ReservedByOtherAccount : AddOutcome

    /** La bolsa ya tiene el máximo de platos distintos del pedido; no se añadió. */
    data object Full : AddOutcome

    /** No se pudo guardar en el teléfono. */
    data object Failed : AddOutcome
}

/** Agrega platos a la bolsa desde la carta. La bolsa vive en [CartStore]; aquí solo se decide qué le pasó al toque. */
@HiltViewModel
class BusinessCartViewModel
    @Inject
    constructor(
        private val store: CartStore,
        private val sessionStore: SessionStore,
    ) : ViewModel() {
        // La caché lleva el sello de la cuenta; lo público lo abre con la cuenta vigente en cada entrega.
        private val cached: StateFlow<ForAccount<Cart?>?> =
            store.cart.stateIn(
                viewModelScope,
                SharingStarted.WhileSubscribed(STOP_TIMEOUT_MILLIS, replayExpirationMillis = 0),
                null,
            )

        val cart: StateFlow<Cart?> = cached.openedFor(sessionStore.state, null) { it }

        // El resultado y el plato pendiente llevan el sello de la cuenta que tocó «Agregar»: el nombre del negocio de la
        // bolsa de A no se le entrega a B ni a un invitado, y «Reemplazar» de B no pisa la bolsa de A.
        private val _outcome = MutableStateFlow<ForAccount<AddOutcome>?>(null)
        val outcome: StateFlow<AddOutcome?> =
            _outcome.openedFor(sessionStore.state, null) { it }

        private var pending: ForAccount<PendingAdd>? = null
        private var job: Job? = null

        /** Un segundo toque mientras se guarda el primero no suma otra vez. */
        fun add(
            businessId: String,
            businessName: String,
            line: CartLine,
        ) = launchOnce {
            var session = settledSession()
            var result = store.add(businessId, businessName, line, session.signedInAccount())
            if (session is SessionState.Unknown) {
                // Se decidió sin saber de quién es el toque. Si entretanto se supo, decide esa cuenta; lo que ya entró (en
                // una bolsa sin dueño) no se repite: solo se le avisa a ella.
                session = sessionStore.state.value
                if (session !is SessionState.Unknown && result !is AddResult.Added) {
                    result = store.add(businessId, businessName, line, session.signedInAccount())
                }
            }
            // La bolsa se consulta con la MISMA cuenta que sella el resultado; si dejó de ser la vigente, no hay resultado.
            val account = session.signedInAccount()
            val request = ForAccount.seal(account, PendingAdd(businessId, businessName, line))
            when (result) {
                null -> {
                    pending = null
                    // Hay una bolsa con dueño y la sesión sigue sin leerse: no se pisa, y se dice que no se guardó.
                    if (session is SessionState.Unknown) _outcome.value = ForAccount.seal(account, AddOutcome.Failed)
                }

                is AddResult.Added -> {
                    pending = null
                    _outcome.value = ForAccount.seal(account, AddOutcome.Added(result.capped))
                }

                is AddResult.OtherBusiness -> {
                    pending = request
                    _outcome.value =
                        ForAccount.seal(account, AddOutcome.OtherBusiness(result.currentBusinessName, businessName))
                }

                // Reservada por otra cuenta: un texto propio (el restaurante puede ser el mismo), sin dar un motivo falso.
                is AddResult.Foreign -> {
                    pending = request
                    _outcome.value = ForAccount.seal(account, AddOutcome.ReservedByOtherAccount)
                }

                AddResult.Full -> {
                    pending = null
                    _outcome.value = ForAccount.seal(account, AddOutcome.Full)
                }
            }
        }

        /**
         * La sesión vigente, esperando a que se lea del aparato (arranque): con la sesión aún desconocida, la dueña de una
         * bolsa reservada se vería como ajena. Si no se conoce a tiempo sigue siendo `Unknown`: la reserva se trata como
         * ajena y la persona decide, y una bolsa con dueño no se toca; nada se pierde sin su confirmación.
         */
        private suspend fun settledSession(): SessionState =
            withTimeoutOrNull(SESSION_WAIT_MILLIS) { sessionStore.state.first { it !is SessionState.Unknown } }
                ?: sessionStore.state.value

        /** La persona aceptó vaciar la bolsa del otro restaurante y empezar con el plato pendiente. */
        fun replaceWithPending() =
            launchOnce {
                val account = sessionStore.state.value.signedInAccount()
                val request = pending?.openFor(account) ?: return@launchOnce
                // Si entró otra cuenta antes de escribir no se tocó nada, y la pregunta sigue sellada para quien la recibió.
                if (!store.replace(request.businessId, request.businessName, request.line, account)) return@launchOnce
                pending = null
                _outcome.value = ForAccount.seal(account, AddOutcome.Added(capped = false))
            }

        /** La pantalla ya mostró el resultado (o la persona eligió «Mantener»). */
        fun consumeOutcome() {
            // El plato pendiente sellado puede ser de otra cuenta: quien consume no lo deja vivo.
            pending = null
            _outcome.value = null
        }

        private fun launchOnce(block: suspend () -> Unit) {
            if (job?.isActive == true) return
            job =
                viewModelScope.launch {
                    try {
                        block()
                    } catch (ignored: IOException) {
                        _outcome.value = ForAccount.seal(sessionStore.state.value.signedInAccount(), AddOutcome.Failed)
                    }
                }
        }

        private data class PendingAdd(
            val businessId: String,
            val businessName: String,
            val line: CartLine,
        )

        private companion object {
            const val STOP_TIMEOUT_MILLIS = 5_000L
            const val SESSION_WAIT_MILLIS = 3_000L
        }
    }
