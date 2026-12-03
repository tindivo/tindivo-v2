package com.tindivo.customer.session

import java.util.concurrent.atomic.AtomicInteger

/**
 * Detecta el fin de la sesión con la que se abrió una pantalla de la cuenta (pedidos, teléfono): un cierre, o una cuenta distinta de la
 * primera que vio con sesión abierta. Lo segundo cubre un cierre y una entrada tan seguidos que `StateFlow` no deja ver
 * el cierre a quien observa. Una vez terminada, sigue terminada.
 */
internal class SessionWatch {
    private var owner: String? = null
    private var ended = false

    fun ended(session: SessionState): Boolean {
        if (session is SessionState.SignedIn && owner == null) owner = session.userId
        val otherAccount = session is SessionState.SignedIn && session.userId != owner
        if (session is SessionState.SignedOut || otherAccount) ended = true
        return ended
    }
}

/** La cuenta con sesión abierta ahora, leída en este momento; `null` si no hay (cerrada o aún sin leer). */
internal fun SessionStore.signedInAccount(): String? = state.value.signedInAccount()

/** La cuenta de esta sesión (ya leída); `null` si está cerrada o aún sin leer. */
internal fun SessionState.signedInAccount(): String? = (this as? SessionState.SignedIn)?.userId

/** La sesión vigente, leída ahora, es la de [account]. */
internal fun SessionStore.isSignedInAs(account: String): Boolean = signedInAccount() == account

/** Esta sesión (ya leída) es la de [account]. Para quien lee la sesión una sola vez y decide con ella. */
internal fun SessionState.isSignedInAs(account: String): Boolean = signedInAccount() == account

/**
 * Esta sesión ya no es la de una pantalla abierta con [account]: se cerró, o entró otra cuenta. Con [account] `null`
 * (la pantalla se abrió sin sesión), cualquier cuenta con sesión cuenta como otra.
 */
internal fun SessionState.endedFor(account: String?): Boolean =
    this is SessionState.SignedOut || (this is SessionState.SignedIn && userId != account)

/**
 * La guarda de «la cuenta no cambió durante la petición». Cada cierre o cambio de cuenta sube la generación
 * ([advance]); quien lanza una petición anota la generación y la cuenta, y al volver pregunta [isCurrent]: sigue siendo
 * la misma generación Y la sesión vigente, leída ahora, es la de la cuenta. La generación sola no basta: solo cambia
 * cuando el colector procesa la sesión, y la continuación de una respuesta ya terminada puede correr antes que él.
 *
 * Nunca traga una cancelación: [guarded] la deja subir.
 */
internal class AccountEpoch(
    private val sessionStore: SessionStore,
) {
    private val counter = AtomicInteger(0)

    /** La generación vigente; se anota antes de lanzar la petición. */
    val generation: Int get() = counter.get()

    /** La cuenta cambió o se cerró: lo anotado hasta aquí deja de valer. */
    fun advance() {
        counter.incrementAndGet()
    }

    fun isCurrent(
        started: Int,
        account: String,
    ): Boolean = started == generation && sessionStore.isSignedInAs(account)

    /** Corre [call] y devuelve su resultado, o `null` si al volver [started] y [account] ya no son los vigentes. */
    suspend fun <T : Any> guarded(
        started: Int,
        account: String,
        call: suspend () -> T,
    ): T? {
        val result = call()
        return if (isCurrent(started, account)) result else null
    }
}
