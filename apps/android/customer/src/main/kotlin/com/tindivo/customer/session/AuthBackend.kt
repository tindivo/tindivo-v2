package com.tindivo.customer.session

/**
 * El token vigente y de quién es. [toString] no lo incluye: un token nunca sale en un log ni en un mensaje.
 */
internal class TokenSnapshot(
    val accessToken: String,
    val userId: String,
    val expiresAtEpochSeconds: Long,
    /** La sesión es de un archivo anterior a la marca de aceptación: no se sabe si la persona aceptó los Términos. */
    val termsUnknown: Boolean = false,
    /** Entrada nueva cuya aceptación aún no recibió el 2xx: la red solo deja pasar el registro de la aceptación (CAX-001). */
    val termsPending: Boolean = false,
) {
    override fun toString(): String = "TokenSnapshot(userId=$userId)"
}

/** Cada cosa que, ella sola, impide restaurar una sesión cerrada que no se pudo borrar. */
internal enum class CloseBarrier {
    /** La nota de cierre pendiente ([SessionFile.markClosePending]). */
    Note,

    /** Sin su clave, lo guardado no se descifra ([SessionFile.destroyKeys]). */
    Key,

    /** Quitar lo guardado sin tocar la nota ni la clave ([SessionFile.erase]). */
    Erase,
}

/**
 * Lo que [SupabaseSessionStore] necesita de Auth, sin tipos del SDK (DES-2): así su lógica se prueba sin red. Toda
 * función lanza si falla; el store decide qué hacer.
 */
internal interface AuthBackend {
    /** La sesión guardada en el aparato, sin refrescarla; `null` si no hay. */
    suspend fun restore(): TokenSnapshot?

    /**
     * Con [termsPending] la sesión se guarda con la marca «aceptación pendiente», en el mismo archivo y de una vez: si el
     * proceso muere antes de [markTermsAccepted], al volver a abrir esa sesión no se restaura (CAX-001).
     */
    suspend fun signInWithGoogle(
        idToken: String,
        rawNonce: String,
        termsPending: Boolean,
    ): TokenSnapshot

    /** Guarda la aceptación como confirmada (también si era pendiente o desconocida): desde ahí sí se restaura. */
    suspend fun markTermsAccepted()

    /** Pide un token nuevo con el refresh token de la sesión actual y guarda el resultado. */
    suspend fun refresh(): TokenSnapshot

    /** Revoca la sesión en el servidor. */
    suspend fun signOut()

    /**
     * Revoca en el servidor una sesión que NO es la guardada en memoria (la que una restauración tardía encontró
     * después de que la persona cerrara sesión): solo la llamada a Auth, sin tocar nada local. Sin valor por defecto: una
     * implementación que olvide revocar dejaría viva en el servidor una sesión que la persona cerró. Es de un solo
     * intento: si falla (sin red), esa sesión queda viva en el servidor hasta que venza; es un riesgo declarado.
     */
    suspend fun revoke(snapshot: TokenSnapshot)

    /** Le pregunta a Auth, con el token de [snapshot], si su cuenta sigue existiendo. Con plazo corto; no lanza por la red. */
    suspend fun askAccount(snapshot: TokenSnapshot): AccountAnswer

    /** La escritura del archivo de la sesión que está en curso, o `null`: ver [SessionWrite]. */
    val writeInFlight: SessionWrite? get() = null

    /** Borra la sesión del aparato. */
    suspend fun clear()

    /** Cerrar la sesión no pudo borrar lo guardado: deja [barrier] para que un reinicio no lo restaure; lanza si falla. */
    suspend fun leave(barrier: CloseBarrier) = Unit

    /** `true` si quedó un cierre pendiente: lo guardado no se restaura hasta poder borrarlo. */
    suspend fun closePending(): Boolean = false
}
