package com.tindivo.customer.feature.cart

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.customer.session.ForAccount
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.openedFor
import com.tindivo.customer.session.signedInAccount
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.io.IOException
import javax.inject.Inject

/** Una opción elegida de un plato, para enseñarla como «Grupo: Opción». */
data class CartOptionUi(
    val group: String,
    val option: String,
)

/** Una línea de la bolsa, ya decidida: los importes son texto para mostrar, nunca para calcular. */
data class CartLineUi(
    val signature: String,
    val name: String,
    val options: List<CartOptionUi>,
    val note: String?,
    val quantity: Int,
    val total: String,
    val canIncrease: Boolean,
    /** La foto del plato tal como se guardó al agregarlo; `null` si no tenía. */
    val imageUrl: String?,
) {
    /** Con 1 unidad, «−» pasa a ser un tacho que quita el plato (y «Quitar» sale). */
    val minusRemoves: Boolean get() = quantity <= 1
}

sealed interface CartUiState {
    /** Aún no se leyó lo guardado: no se enseña «vacía» por un instante. */
    data object Loading : CartUiState

    data object Empty : CartUiState

    data class Filled(
        val businessId: String,
        val businessName: String,
        val lines: List<CartLineUi>,
        val subtotal: String,
    ) : CartUiState
}

internal fun Cart?.toUi(): CartUiState {
    if (this == null || isEmpty()) return CartUiState.Empty
    return CartUiState.Filled(
        businessId = businessId,
        businessName = businessName,
        lines =
            lines.map { line ->
                CartLineUi(
                    signature = line.signature,
                    name = line.name,
                    options = line.modifiers.map { CartOptionUi(it.groupName, it.optionName) },
                    note = line.note,
                    quantity = line.quantity,
                    total = requireAmountText(line.total),
                    canIncrease = line.quantity < MAX_QUANTITY,
                    imageUrl = line.imageUrl,
                )
            },
        subtotal = requireAmountText(subtotal),
    )
}

@HiltViewModel
class CartViewModel
    @Inject
    constructor(
        private val store: CartStore,
        private val sessionStore: SessionStore,
    ) : ViewModel() {
        // Lo que se guarda en caché lleva el sello de la cuenta, y `replayExpirationMillis = 0` suelta la copia al quedarse
        // sin suscriptores. Lo que se publica ([state]) abre el sello con la cuenta vigente en cada entrega, también la
        // repetición al volver a suscribirse dentro de los 5 s.
        private val cached: StateFlow<ForAccount<CartUiState>?> =
            store.cart
                .map { sealed -> sealed.map { it.cart.toUi() } }
                .stateIn(
                    viewModelScope,
                    SharingStarted.WhileSubscribed(STOP_TIMEOUT_MILLIS, replayExpirationMillis = 0),
                    null,
                )

        val state: StateFlow<CartUiState> =
            cached.openedFor({ sessionStore.state.value.signedInAccount() }, CartUiState.Loading) { it }

        /** Suma o resta una unidad a la línea; se queda dentro de 1..[MAX_QUANTITY]. */
        fun changeQuantity(
            signature: String,
            delta: Int,
        ) {
            val line = (state.value as? CartUiState.Filled)?.lines?.firstOrNull { it.signature == signature } ?: return
            launchStore { store.setQuantity(signature, line.quantity + delta) }
        }

        fun remove(signature: String) = launchStore { store.remove(signature) }

        fun clear() = launchStore { store.clear() }

        // Si no se puede escribir en el teléfono, la bolsa se queda como estaba y la pantalla sigue mostrándola.
        private fun launchStore(block: suspend () -> Unit) {
            viewModelScope.launch {
                try {
                    block()
                } catch (ignored: IOException) {
                    // La bolsa que se ve es la que está guardada: no hay nada que deshacer.
                }
            }
        }

        private companion object {
            const val STOP_TIMEOUT_MILLIS = 5_000L
        }
    }
