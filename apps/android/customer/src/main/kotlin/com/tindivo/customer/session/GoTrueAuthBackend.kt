package com.tindivo.customer.session

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.time.Clock
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** Lo que se guarda cifrado en el aparato (en [SessionFile]). [toString] no incluye ningún token. */
@Serializable
internal class StoredSession(
    val accessToken: String,
    val refreshToken: String,
    val userId: String,
    val expiresAtEpochSeconds: Long,
    // Con valor por defecto: lo guardado sin este campo sigue leyéndose. Solo se escribe cuando es `true`.
    val refreshSpent: Boolean = false,
    // Tres valores (CAX-001): `true` confirmada, `false` pendiente (la sesión se guardó antes de registrar la aceptación) y
    // `null` DESCONOCIDA: lo guardado por la versión anterior no trae el campo y nunca vale como confirmada.
    val termsAccepted: Boolean? = null,
) {
    fun isComplete(): Boolean = accessToken.isNotBlank() && refreshToken.isNotBlank() && userId.isNotBlank()

    override fun toString(): String = "StoredSession(userId=$userId)"
}

/** Auth respondió con un estado que no es 2xx. Solo el código: el cuerpo puede llevar datos de la cuenta. */
internal class AuthHttpException(
    val code: Int,
) : IOException("Auth respondió $code")

/**
 * La petición a Auth falló ANTES de empezar a escribirse (no se resolvió el nombre, no hubo conexión, venció el timeout
 * de conexión o falló el handshake TLS): Auth no pudo recibir el refresh token. Un timeout de LECTURA, o cualquier corte
 * después de empezar a enviar, NO es esto: ahí Auth pudo haberlo recibido y rotado.
 */
internal class AuthNotReachedException(
    cause: IOException,
) : IOException("Auth no se alcanzó: ${cause.javaClass.simpleName}", cause)

/** La respuesta de `POST /token` de Auth (GoTrue); lo demás que trae (correo, metadatos) no se lee. */
@Serializable
private class TokenResponse(
    @SerialName("access_token") val accessToken: String,
    @SerialName("refresh_token") val refreshToken: String,
    @SerialName("expires_in") val expiresIn: Long? = null,
    @SerialName("expires_at") val expiresAt: Long? = null,
    val user: TokenUser,
)

@Serializable
private class TokenUser(
    val id: String,
)

/** De un error de Auth, solo su código. */
@Serializable
private class AuthError(
    @SerialName("error_code") val errorCode: String? = null,
)

private const val USER_NOT_FOUND = "user_not_found"
private const val HTTP_FORBIDDEN = 403
private const val HTTP_TOO_MANY_REQUESTS = 429
private const val HTTP_SERVER_ERROR = 500
private const val ASK_TIMEOUT_SECONDS = 5L
private const val MAX_ERROR_BYTES = 4_096L

private val JSON_MEDIA = "application/json".toMediaType()

/**
 * [AuthBackend] sobre la API REST de Auth (GoTrue), sin SDK (D-54 opción REST): tres llamadas con el OkHttp que la app
 * ya trae. Las escrituras y las llamadas a Auth las serializa [SupabaseSessionStore] con su único `Mutex`; la
 * restauración ([restore]) corre fuera de él, y por eso [stored] y [epoch] son seguros entre hilos.
 *
 * @param authUrl `https://<proyecto>.supabase.co/auth/v1/` (con la barra final).
 * @param client sin el `BearerAuthInterceptor` de la API, sin reintentos y sin seguir redirecciones: un refresh
 *   token solo vale una vez, y una redirección podría llevar el cuerpo a otro sitio.
 */
internal class GoTrueAuthBackend(
    private val authUrl: HttpUrl,
    private val publishableKey: String,
    private val client: OkHttpClient,
    private val file: SessionFile,
    private val clock: Clock,
    private val io: CoroutineDispatcher,
) : AuthBackend {
    private val json = Json { ignoreUnknownKeys = true }

    @Volatile
    private var stored: StoredSession? = null

    // Cambia cada vez que algo reemplaza la sesión (cerrar, entrar): una restauración que terminó tarde, con la E/S
    // colgada, ve que el contador cambió y ya no publica ni borra nada de la cuenta anterior.
    private val epoch = AtomicInteger()

    private val writer = SessionWriter(file, io)

    override suspend fun restore(): TokenSnapshot? {
        val startEpoch = epoch.get()
        return restoreFrom(startEpoch)
    }

    private suspend fun restoreFrom(startEpoch: Int): TokenSnapshot? =
        withContext(io) {
            // Un cierre quedó a medias: la sesión guardada no se restaura nunca; se intenta borrarla otra vez.
            if (file.closePending()) {
                publish(startEpoch, null)
                try {
                    if (epoch.get() == startEpoch) file.delete()
                } catch (_: IOException) {
                    // Sigue pendiente: la nota se queda y el próximo arranque (o «Reintentar») lo vuelve a intentar.
                }
                return@withContext null
            }
            val plain = file.read { epoch.get() == startEpoch } ?: return@withContext null
            val session =
                try {
                    json.decodeFromString<StoredSession>(plain).takeIf { it.isComplete() }
                } catch (_: SerializationException) {
                    null
                } catch (_: IllegalArgumentException) {
                    null
                }
            // Lo guardado que no se entiende vale como sin sesión, y se borra para no volver a leerlo. Igual si está
            // marcado como gastado: el refresco anterior pudo gastar ese token en Auth y la respuesta no llegó a guardarse.
            // También si la aceptación de los Términos quedó pendiente: esa sesión no se restaura (CAX-001). Una DESCONOCIDA
            // (archivo anterior) sí se restaura, pero la app queda bloqueada hasta que la persona acepte.
            if (session == null || session.refreshSpent || session.termsAccepted == false) {
                if (epoch.get() == startEpoch) file.delete()
                publish(startEpoch, null)
                return@withContext null
            }
            // Aunque la época haya cambiado y `publish` descarte la sesión, se devuelve el snapshot a propósito: quien llama
            // (el almacén) decide qué hacer con una sesión tardía (revocarla en el servidor), no este backend.
            publish(startEpoch, session)
            session.toSnapshot()
        }

    override suspend fun signInWithGoogle(
        idToken: String,
        rawNonce: String,
        termsPending: Boolean,
    ): TokenSnapshot {
        val body =
            buildJsonObject {
                put("provider", "google")
                put("id_token", idToken)
                put("nonce", rawNonce)
            }
        return adopt(token("id_token", body.toString()), accepted = !termsPending)
    }

    override suspend fun refresh(): TokenSnapshot {
        val current = checkNotNull(stored) { "no hay sesión que refrescar" }
        val body = buildJsonObject { put("refresh_token", current.refreshToken) }
        // Antes de enviar, el archivo queda marcado: si el proceso muere a mitad, ese token pudo gastarse en Auth y no
        // debe reenviarse. Si no se puede escribir la marca, no se envía nada.
        save(current, spent = true)
        val response =
            try {
                token("refresh_token", body.toString())
            } catch (e: IOException) {
                // Solo si la petición nunca salió el token sigue valiendo: se quita la marca. Otro fallo la deja puesta.
                if (e.neverReachedAuth()) save(current, spent = false)
                throw e
            }
        return adopt(response, current.termsAccepted)
    }

    override suspend fun markTermsAccepted() {
        val current = stored ?: return
        if (current.termsAccepted == true) return
        val accepted =
            StoredSession(
                current.accessToken,
                current.refreshToken,
                current.userId,
                current.expiresAtEpochSeconds,
                refreshSpent = current.refreshSpent,
                termsAccepted = true,
            )
        persist(accepted)
        replaceSession(accepted)
    }

    private suspend fun persist(session: StoredSession) = writer.write(json.encodeToString(session))

    override val writeInFlight: SessionWrite? get() = writer.inFlight

    private suspend fun save(
        session: StoredSession,
        spent: Boolean,
    ) {
        val toWrite =
            StoredSession(
                session.accessToken,
                session.refreshToken,
                session.userId,
                session.expiresAtEpochSeconds,
                refreshSpent = spent,
                termsAccepted = session.termsAccepted,
            )
        persist(toWrite)
    }

    /** `scope=local`: revoca solo la sesión de este aparato. Sin sesión no hay nada que revocar. */
    override suspend fun signOut() {
        val accessToken = stored?.accessToken ?: return
        logout(accessToken)
    }

    override suspend fun revoke(snapshot: TokenSnapshot) = logout(snapshot.accessToken)

    // Comprobado contra GoTrue v2.192: solo una cuenta borrada contesta 403 `user_not_found`. Viva, con la sesión revocada
    // contesta `session_not_found`; con el token vencido o alterado, `bad_jwt`. Busca a la cuenta antes que a la sesión.
    override suspend fun askAccount(snapshot: TokenSnapshot): AccountAnswer =
        withContext(io) {
            val request =
                Request
                    .Builder()
                    .url(authUrl.newBuilder().addPathSegment("user").build())
                    .header("apikey", publishableKey)
                    .header("Authorization", "Bearer ${snapshot.accessToken}")
                    .build()
            try {
                client
                    .newBuilder()
                    .callTimeout(ASK_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                    .build()
                    .newCall(request)
                    .execute()
                    .use { response ->
                        when {
                            response.code == HTTP_FORBIDDEN -> {
                                val body = response.peekBody(MAX_ERROR_BYTES).string()
                                if (errorCode(body) == USER_NOT_FOUND) AccountAnswer.Gone else AccountAnswer.NotProven
                            }

                            response.code == HTTP_TOO_MANY_REQUESTS || response.code >= HTTP_SERVER_ERROR -> {
                                AccountAnswer.NoAnswer
                            }

                            else -> {
                                AccountAnswer.NotProven
                            }
                        }
                    }
            } catch (_: IOException) {
                AccountAnswer.NoAnswer
            }
        }

    private fun errorCode(body: String): String? =
        try {
            json.decodeFromString<AuthError>(body).errorCode
        } catch (_: IllegalArgumentException) {
            // SerializationException hereda de IllegalArgumentException.
            null
        }

    private suspend fun logout(accessToken: String) {
        val url =
            authUrl
                .newBuilder()
                .addPathSegment("logout")
                .addQueryParameter("scope", "local")
                .build()
        post(url, "{}", bearer = accessToken)
    }

    // Solo publica si nada reemplazó la sesión desde que empezó la restauración.
    // El «comprobar la época y luego borrar» de [restoreFrom] no es atómico: lo cubre que entrar espera a que la
    // restauración termine (SupabaseSessionStore.awaitIoSettled), así que ninguna sesión nueva se escribe mientras
    // una lectura vieja sigue viva. Esta guarda es la segunda barrera.
    @Synchronized
    private fun publish(
        startEpoch: Int,
        session: StoredSession?,
    ) {
        if (epoch.get() == startEpoch) stored = session
    }

    @Synchronized
    private fun replaceSession(session: StoredSession?) {
        epoch.incrementAndGet()
        stored = session
    }

    override suspend fun clear() {
        replaceSession(null)
        withContext(io) { file.delete() }
    }

    override suspend fun leave(barrier: CloseBarrier) =
        withContext(io) {
            when (barrier) {
                CloseBarrier.Note -> file.markClosePending()
                CloseBarrier.Key -> file.destroyKeys()
                CloseBarrier.Erase -> file.erase()
            }
        }

    override suspend fun closePending(): Boolean = withContext(io) { file.closePending() }

    private suspend fun token(
        grantType: String,
        body: String,
    ): TokenResponse {
        val url =
            authUrl
                .newBuilder()
                .addPathSegment("token")
                .addQueryParameter("grant_type", grantType)
                .build()
        val text = post(url, body, bearer = null)
        return try {
            json.decodeFromString<TokenResponse>(text)
        } catch (_: SerializationException) {
            // Sin causa a propósito: sus mensajes pueden citar fragmentos del JSON, con tokens.
            throw IOException("respuesta de Auth ilegible")
        } catch (_: IllegalArgumentException) {
            throw IOException("respuesta de Auth ilegible")
        }
    }

    private suspend fun adopt(
        response: TokenResponse,
        accepted: Boolean?,
    ): TokenSnapshot {
        // Hora LOCAL de recepción + expires_in: `expires_at` es hora del servidor y con el reloj del teléfono corrido
        // forzaría un refresco en cada llamada. Solo si falta `expires_in` se usa `expires_at`.
        val expiresAt =
            response.expiresIn?.let { clock.instant().epochSecond + it }
                ?: response.expiresAt
                ?: throw IOException("Auth devolvió una sesión sin vencimiento")
        val session =
            StoredSession(
                response.accessToken,
                response.refreshToken,
                response.user.id,
                expiresAt,
                termsAccepted = accepted,
            )
        if (!session.isComplete()) throw IOException("Auth devolvió una sesión incompleta")
        persist(session)
        replaceSession(session)
        return session.toSnapshot()
    }

    private suspend fun post(
        url: HttpUrl,
        body: String,
        bearer: String?,
    ): String =
        withContext(io) {
            val request =
                Request
                    .Builder()
                    .url(url)
                    .header("apikey", publishableKey)
                    .apply { if (bearer != null) header("Authorization", "Bearer $bearer") }
                    .post(body.toRequestBody(JSON_MEDIA))
                    .build()
            // `requestHeadersStart` es el primer instante en que algo de la petición puede salir al servidor: si el fallo
            // llega antes (DNS, conexión, connect timeout, TLS), Auth nunca la vio. Es el criterio más fiable: no depende
            // del tipo de excepción ni de su mensaje.
            val sent = AtomicBoolean(false)
            val listener =
                object : EventListener() {
                    override fun requestHeadersStart(call: Call) {
                        sent.set(true)
                    }
                }
            try {
                client
                    .newBuilder()
                    .eventListener(listener)
                    .build()
                    .newCall(request)
                    .execute()
                    .use { response ->
                        if (!response.isSuccessful) throw AuthHttpException(response.code)
                        response.body.string()
                    }
            } catch (e: AuthHttpException) {
                throw e
            } catch (e: IOException) {
                if (sent.get()) throw e
                throw AuthNotReachedException(e)
            }
        }

    private fun StoredSession.toSnapshot() =
        TokenSnapshot(
            accessToken,
            userId,
            expiresAtEpochSeconds,
            termsUnknown = termsAccepted == null,
            termsPending = termsAccepted == false,
        )
}
