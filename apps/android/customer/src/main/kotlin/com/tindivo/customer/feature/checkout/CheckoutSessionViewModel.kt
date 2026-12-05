package com.tindivo.customer.feature.checkout

import androidx.lifecycle.ViewModel
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject

/**
 * Lee la sesión real, no lo que la pantalla alcanzó a pintar: al volver de Entrar, «hay sesión» se decide aquí y no con
 * la fase del checkout, que se actualiza un instante después.
 */
@HiltViewModel
class CheckoutSessionViewModel
    @Inject
    constructor(
        private val sessionStore: SessionStore,
    ) : ViewModel() {
        fun isSignedIn(): Boolean = sessionStore.state.value is SessionState.SignedIn
    }
