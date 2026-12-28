package com.tindivo.customer.session

import kotlinx.coroutines.delay
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset

/** Doble de [AuthBackend] para las pruebas del almacén de sesión: cuenta llamadas y deja suspender restore, refresh y la entrada. */
internal class FakeBackend : AuthBackend {
    var stored: TokenSnapshot? = null
    var refreshResult: suspend () -> TokenSnapshot = { error("sin configurar") }
    var signInResult: () -> TokenSnapshot = { error("sin configurar") }
    var restoreGate: (suspend () -> Unit)? = null

    /** Corre dentro de la entrada, con el candado del almacén tomado: la prueba la deja a medias ahí. */
    var signInGate: (suspend () -> Unit)? = null
    var signOutFails = false
    var refreshCalls = 0
    var clearCalls = 0

    /** Cuántas llamadas a [clear] lanzan antes de que una funcione (el disco falla y se reintenta). */
    var clearFailuresLeft = 0

    /** Corre dentro de [clear], antes de borrar: la prueba mira qué ve el resto de la app en ese instante. */
    var onClear: (() -> Unit)? = null

    /** Con `true`, [clear] borra lo guardado, como el archivo cifrado de verdad: lo que ve un reinicio. */
    var clearErasesStored = false
    var signOutCalls = 0

    override suspend fun restore(): TokenSnapshot? {
        restoreGate?.invoke()
        return stored
    }

    var markTermsCalls = 0

    /** Corre dentro de [markTermsAccepted]: la prueba deja la marca colgada ahí. */
    var markTermsGate: (suspend () -> Unit)? = null

    /** Lo «guardado en disco» por esta doble: la marca de la aceptación lo ESCRIBE y [clear] lo borra, como el archivo real. */
    var disk: String? = null

    override suspend fun markTermsAccepted() {
        markTermsGate?.invoke()
        markTermsCalls++
        disk = "aceptada"
    }

    override suspend fun signInWithGoogle(
        idToken: String,
        rawNonce: String,
        termsPending: Boolean,
    ): TokenSnapshot {
        signInGate?.invoke()
        return signInResult()
    }

    override suspend fun refresh(): TokenSnapshot {
        refreshCalls++
        delay(REFRESH_MILLIS)
        return refreshResult()
    }

    override suspend fun signOut() {
        signOutCalls++
        if (signOutFails) error("sin red")
    }

    /** Sesiones revocadas con [revoke] (la que una restauración tardía encontró tras cerrar sesión). */
    val revoked = mutableListOf<String>()

    /** Con `true`, [revoke] falla (sin red): el almacén no se rompe. */
    var revokeFails = false

    /** Cuántas veces se intentó revocar (también si falló). */
    var revokeAttempts = 0

    /** Corre dentro de [revoke], antes de anotar: la prueba deja la revocación en vuelo ahí (y cancela a quien llama). */
    var revokeGate: (suspend () -> Unit)? = null

    override suspend fun revoke(snapshot: TokenSnapshot) {
        revokeAttempts++
        revokeGate?.invoke()
        if (revokeFails) error("sin red")
        revoked += snapshot.accessToken
    }

    /** Lo que Auth contesta a [askAccount], y los tokens con que se le preguntó. */
    var accountAnswer: suspend () -> AccountAnswer = { AccountAnswer.NotProven }
    val askedWith = mutableListOf<String>()

    override suspend fun askAccount(snapshot: TokenSnapshot): AccountAnswer {
        askedWith += snapshot.accessToken
        return accountAnswer()
    }

    /** Lo que responde [closePending] al restaurar: un cierre que quedó a medias en el aparato. */
    var closePendingFlag = false

    override suspend fun closePending(): Boolean = closePendingFlag

    /** Corre al dejar la nota de cierre: la prueba deja la nota colgada ahí. */
    var markClosePendingGate: (suspend () -> Unit)? = null

    override suspend fun leave(barrier: CloseBarrier) {
        when (barrier) {
            CloseBarrier.Note -> {
                markClosePendingGate?.invoke()
            }

            CloseBarrier.Key -> {
                destroyKeysCalls++
                destroyKeysGate?.invoke()
            }

            CloseBarrier.Erase -> {
                disk = null
            }
        }
    }

    /** Corre al destruir la clave aparte: la prueba deja la destrucción de la clave colgada ahí. */
    var destroyKeysGate: (suspend () -> Unit)? = null
    var destroyKeysCalls = 0

    /** Corre dentro de [clear]: la prueba deja el borrado colgado ahí. */
    var clearGate: (suspend () -> Unit)? = null

    override suspend fun clear() {
        clearCalls++
        clearGate?.invoke()
        disk = null
        onClear?.invoke()
        if (clearFailuresLeft > 0) {
            clearFailuresLeft--
            error("disco")
        }
        if (clearErasesStored) stored = null
    }

    private companion object {
        const val REFRESH_MILLIS = 100L
    }
}

/** El «ahora» fijo de las pruebas del almacén de sesión. */
internal const val TEST_NOW = 1_000_000L

internal val testClock: Clock = Clock.fixed(Instant.ofEpochSecond(TEST_NOW), ZoneOffset.UTC)

internal fun testSnapshot(
    token: String,
    expiresIn: Long = 3600,
) = TokenSnapshot(token, "user-1", TEST_NOW + expiresIn)
