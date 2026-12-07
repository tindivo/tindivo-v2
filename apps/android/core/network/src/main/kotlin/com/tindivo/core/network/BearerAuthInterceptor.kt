package com.tindivo.core.network

import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * De dónde sale el token de acceso. La implementación vive detrás de `SessionStore` (CLI-7): aquí no se sabe nada del
 * SDK de Auth.
 */
interface AccessTokenSource {
    /** El token vigente, o `null` si no hay sesión. */
    suspend fun accessToken(): String?

    /** Pide un token nuevo a Auth; `null` si la sesión ya no vale (revocada, refresh caducado, sin red). */
    suspend fun refresh(): String?

    /**
     * Igual que [refresh], pero atado al token que el servidor acaba de rechazar con 401: quien lo implementa decide
     * refrescar (o, si falla, cerrar la sesión) bajo el MISMO candado con el que mira si la sesión vigente sigue siendo
     * la de [rejected]. Si ya es otra (la persona salió y entró otra cuenta), no refresca ni cierra nada y devuelve el
     * token vigente (o `null` sin sesión). Es la que llama [TokenRefreshGate]. No tiene valor por defecto a propósito:
     * un envoltorio que solo reenviara [refresh] perdería la garantía sin avisar.
     */
    suspend fun refresh(rejected: String): String?

    /**
     * El token y, leído bajo el MISMO candado y DESPUÉS de restaurar la sesión, si está bloqueada hasta aceptar los
     * Términos. Por defecto, sin bloqueo.
     */
    suspend fun accessGrant(): AccessGrant = AccessGrant(accessToken(), onlyForTermsAcceptance = false)

    /**
     * Espera, FUERA de cualquier candado, a que se resuelva la aceptación pendiente de una entrada nueva y devuelve el
     * permiso vigente: con la aceptación confirmada, el token; si la sesión se cerró, sin token. Por defecto no espera.
     */
    suspend fun awaitTermsResolution(): AccessGrant = accessGrant()
}

/**
 * Lo que la capa de red necesita para decidir. Con [onlyForTermsAcceptance] el token solo va a
 * `POST /customer/terms-acceptance`; cualquier otra petición a la API falla en local, sin salir a la red. Si además
 * [termsPending] (entrada nueva a la espera del 2xx de la aceptación), la petición espera ese 2xx en vez de fallar.
 */
class AccessGrant(
    val token: String?,
    val onlyForTermsAcceptance: Boolean,
    val termsPending: Boolean = false,
    /**
     * Hay sesión, pero ahora no hay token utilizable porque Auth no se alcanzó (sin señal con el token vencido). No es
     * «sin sesión»: la petición falla como error de red y no sale sin token (una 401 se leería como sesión caducada).
     */
    val sessionUnreachable: Boolean = false,
)

/** La petición no salió: la sesión espera la aceptación de los Términos. */
class SessionBlockedException : IOException("sesión bloqueada hasta aceptar los Términos")

/**
 * La sesión no contestó dentro del presupuesto de la llamada (la cola del candado o la restauración se colgaron). Es una
 * [IOException] a propósito: la app la ve como un error de red con reintento, y NUNCA como un 401, que las pantallas
 * leen como sesión caducada y cerrarían una sesión sana solo porque el teléfono va lento.
 */
class SessionUnavailableException : IOException("la sesión no respondió a tiempo")

/**
 * El refresco único de CLI-7: si varias peticiones reciben 401 con el mismo token a la vez, solo la primera refresca;
 * las demás esperan y se quedan con el token que trajo esa.
 */
class TokenRefreshGate(
    private val source: AccessTokenSource,
) {
    private val mutex = Mutex()

    // El último token cuyo refresco no trajo nada: las peticiones que esperaban con ese mismo token no vuelven a
    // intentarlo (un solo refresco por token rechazado, también cuando falla).
    private var failedFor: String? = null

    /** [rejected] es el token que el servidor acaba de rechazar con 401. */
    suspend fun replacementFor(rejected: String): String? =
        mutex.withLock {
            val current = source.accessToken()
            when {
                current != null && current != rejected -> current
                rejected == failedFor -> null
                else -> source.refresh(rejected).also { if (it == null) failedFor = rejected }
            }
        }
}

/**
 * Pone `Authorization: Bearer` en las peticiones a la API y en ninguna otra: el token nunca sale hacia otro origen
 * (las fotos de la carta, por ejemplo, van a Storage). Ante un 401 con token, refresca una vez por [TokenRefreshGate]
 * y repite la petición una sola vez; si vuelve el 401, o el refresco no trae token, se devuelve tal cual y quien
 * llama lo trata como sesión caducada.
 *
 * Repetir tras un 401 no duplica nada: la API comprueba la sesión antes de tocar datos. Se coloca después de
 * [ClientHeadersInterceptor] y antes de [RetryInterceptor], que nunca reintenta un 401.
 *
 * El código de OkHttp es bloqueante y corre en sus hilos; por eso el puente bloqueante (KT-5 de `excepciones.md`, el
 * único archivo de producción que lo usa; lo vigila `RunBlockingConfinadoTest`).
 *
 * TOPE (KT-5): toda espera de la sesión (el permiso inicial, la espera de los Términos y el reemplazo tras el 401) gasta
 * el MISMO presupuesto de la llamada ([waitBudgetMillis], 30 s por defecto). Al vencer lanza [SessionUnavailableException]
 * (una [IOException]: la app la ve como error de red con reintento); nunca sigue sin token ni devuelve el 401 (las
 * pantallas lo leerían como sesión caducada). La espera se parte en tramos de 250 ms para notar si se canceló la llamada.
 *
 * RESIDUO declarado: el tope es duro para la ESPERA (la cola del candado y la restauración). Si este mismo hilo ya tiene
 * el candado y está refrescando, ese tramo es `NonCancellable` a propósito en el almacén: termina cuando Auth conteste
 * (lo acota el `callTimeout` de Auth, 20 s) y recién entonces sale esta espera, con [SessionUnavailableException] si el
 * presupuesto ya venció. Una escritura de disco colgada dentro del candado sigue sin tope (riesgo ya declarado en
 * `SupabaseSessionStore`, que no se toca aquí).
 */
class BearerAuthInterceptor(
    private val apiOrigin: HttpUrl,
    private val source: AccessTokenSource,
    private val gate: TokenRefreshGate = TokenRefreshGate(source),
    // Presupuesto de espera de UNA llamada. Solo las pruebas lo cambian: producción usa el valor por defecto.
    private val waitBudgetMillis: Long = TERMS_WAIT_MILLIS,
) : Interceptor {
    init {
        require(waitBudgetMillis > 0) { "waitBudgetMillis debe ser positivo" }
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (!request.url.isSameOrigin(apiOrigin)) return chain.proceed(request)
        // El presupuesto de espera es UNO por llamada: el reenvío tras un 401 gasta el mismo, no lo reinicia.
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(waitBudgetMillis)
        val token = authorize(chain, request, deadline)
        return if (token == null) chain.proceed(request) else proceedWithToken(chain, request, token, deadline)
    }

    // La decisión de autorización, la misma para la salida inicial y para el reenvío (CAX-001): con el estado ya
    // restaurado y vigente, nunca antes de saber si la aceptación está confirmada.
    private fun authorize(
        chain: Interceptor.Chain,
        request: Request,
        deadline: Long,
    ): String? {
        var grant = awaitSession(chain, deadline) { source.accessGrant() }
        if (grant.onlyForTermsAcceptance && !request.isTermsAcceptance()) {
            if (!grant.termsPending) throw SessionBlockedException()
            grant = awaitAcceptance(chain, deadline)
        }
        if (grant.sessionUnreachable) throw SessionUnavailableException()
        return grant.token
    }

    // Las pantallas que esperan a la sesión cargan en cuanto la entrada se publica, antes del 2xx de la aceptación: esa
    // petición espera aquí (fuera del candado de la sesión) en vez de fallar. runBlocking es válido porque OkHttp corre
    // los interceptores en sus propios hilos, nunca en el principal. La espera va en tramos cortos para notar si se
    // canceló la llamada (runBlocking no se entera) y soltar el hilo. Si la aceptación no se confirma, la sesión se
    // cierra o vence el tope, falla como siempre y no sale a la red.
    private fun awaitAcceptance(
        chain: Interceptor.Chain,
        deadline: Long,
    ): AccessGrant {
        var resolved: AccessGrant? = null
        while (resolved == null && System.nanoTime() < deadline) {
            resolved = runBlocking { withTimeoutOrNull(WAIT_SLICE_MILLIS) { source.awaitTermsResolution() } }
            if (resolved == null && chain.call().isCanceled()) throw IOException("Canceled")
        }
        val usable = resolved != null && resolved.token != null && !resolved.onlyForTermsAcceptance
        if (!usable) throw SessionBlockedException()
        return checkNotNull(resolved)
    }

    // Espera [block] hasta el [deadline] de la llamada, en tramos de 250 ms. El trabajo se lanza UNA vez y los tramos solo
    // esperan su resultado: cancelar la espera de un tramo no cancela el trabajo, así que la petición no pierde su turno
    // en la cola del candado cada 250 ms. Al vencer, o si se canceló la llamada, se cancela el trabajo y se sale.
    private fun <T> awaitSession(
        chain: Interceptor.Chain,
        deadline: Long,
        block: suspend () -> T,
    ): T =
        runBlocking {
            // T puede ser nulo: el resultado va envuelto para distinguir «no llegó» de «llegó null».
            val work = async { Done(block()) }
            try {
                var done: Done<T>? = null
                while (done == null) {
                    val left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
                    if (left <= 0) throw SessionUnavailableException()
                    done = withTimeoutOrNull(minOf(WAIT_SLICE_MILLIS, left)) { work.await() }
                    if (done == null && chain.call().isCanceled()) throw IOException("Canceled")
                }
                done.value
            } finally {
                work.cancel()
            }
        }

    private fun proceedWithToken(
        chain: Interceptor.Chain,
        request: Request,
        token: String,
        deadline: Long,
    ): Response {
        val response = chain.proceed(request.withBearer(token))
        if (response.code != HTTP_UNAUTHORIZED) return response
        // El reenvío pasa por la misma decisión que la salida inicial, con el estado de ahora: una entrada pendiente
        // publicada mientras la petición volaba la hace esperar el 2xx (o fallar si la sesión se cierra).
        return try {
            val replaced = awaitSession(chain, deadline) { gate.replacementFor(token) } != null
            val fresh = if (replaced) authorize(chain, request, deadline) else null
            if (fresh == null) return response
            response.close()
            chain.proceed(request.withBearer(fresh))
        } catch (e: IOException) {
            response.close()
            throw e
        }
    }
}

private class Done<T>(
    val value: T,
)

private const val HTTP_UNAUTHORIZED = 401
private const val TERMS_WAIT_MILLIS = 30_000L
private const val WAIT_SLICE_MILLIS = 250L

private fun Request.isTermsAcceptance(): Boolean =
    method == "POST" && url.encodedPath.endsWith("/customer/terms-acceptance")

private fun Request.withBearer(token: String): Request = newBuilder().header("Authorization", "Bearer $token").build()

private fun HttpUrl.isSameOrigin(other: HttpUrl): Boolean =
    scheme == other.scheme && host == other.host && port == other.port
