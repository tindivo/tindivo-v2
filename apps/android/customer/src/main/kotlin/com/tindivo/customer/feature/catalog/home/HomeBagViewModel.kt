package com.tindivo.customer.feature.catalog.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.session.ForAccount
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.openedFor
import com.tindivo.customer.session.signedInAccount
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import javax.inject.Inject

/** Las unidades que hay en la bolsa, para el contador de la barra superior del Inicio. Solo lee: no toca la bolsa. */
@HiltViewModel
class HomeBagViewModel
    @Inject
    constructor(
        cartStore: CartStore,
        sessionStore: SessionStore,
    ) : ViewModel() {
        // La caché lleva el sello de la cuenta; lo público lo abre con la cuenta vigente en cada entrega.
        private val cached: StateFlow<ForAccount<Int>?> =
            cartStore.cart
                .map { sealed -> sealed.map { it.cart?.count ?: 0 } }
                .stateIn(
                    viewModelScope,
                    SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS, replayExpirationMillis = 0),
                    null,
                )

        val count: StateFlow<Int> = cached.openedFor({ sessionStore.state.value.signedInAccount() }, 0) { it }

        private companion object {
            const val STOP_TIMEOUT_MS = 5_000L
        }
    }
