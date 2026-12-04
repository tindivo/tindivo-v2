package com.tindivo.customer.support

import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** Sin sesión: para las pruebas de la bolsa que no hablan de cuentas (las bolsas sin dueño las ve cualquiera). */
internal val NO_ACCOUNT_SESSION: StateFlow<SessionState> = MutableStateFlow(SessionState.SignedOut)

/** El almacén de sesión que corresponde: nadie con sesión (un invitado). */
internal val NO_ACCOUNT_SESSION_STORE = FakeSessionStore(SessionState.SignedOut)
