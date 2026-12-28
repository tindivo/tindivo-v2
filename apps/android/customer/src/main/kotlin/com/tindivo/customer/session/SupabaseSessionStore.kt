package com.tindivo.customer.session

import com.tindivo.core.network.AccessGrant
import com.tindivo.core.network.RetryAfterShieldInterceptor
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Authenticator
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.UnknownHostException
import java.time.Clock
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.cancellation.CancellationException

/** Si al token le quedan menos segundos que esto, se refresca antes de usarlo. */
private const val REFRESH_MARGIN_SECONDS = 60L

/** Lo máximo que una llamada espera a que termine la restauración del archivo cifrado (Keystore y disco). */
internal const val RESTORE_TIMEOUT_MILLIS = 15_000L

/** Cada cuánto mira quien quiere cerrar la sesión si una escritura del archivo sigue parada. */
private const val STALL_CHECK_MILLIS = 5_000L

/**
 * La sesión del cliente sobre Auth (CLI-7). Todo lo que cambia la sesión (restaurar, entrar, refrescar, salir) pasa
 * por UN [Mutex]: nunca hay dos llamadas a Auth a la vez, y como Auth rota el refresh token, dos refrescos
 * simultáneos dejarían a uno con un token ya gastado.
 *
 * El refresco es solo el que se pide aquí: el de [refresh] (lo llama `TokenRefreshGate` ante un 401) y uno
 * proactivo en [accessToken]. Auth no refresca por su cuenta.
 *
 * La restauración del archivo cifrado (Keystore y disco) corre una sola vez FUERA del candado y cada llamada la espera
 * hasta [RESTORE_TIMEOUT_MILLIS]; si no responde, sale por su camino de fallo de siempre. Entrar espera además a que
 * la restauración TERMINE de verdad (nunca la salta): escribir una sesión nueva con una lectura vieja a medias
 * podría borrarla. Si la restauración no termina nunca, [state] se queda en `Unknown`: qué mostrar entonces es una
 * decisión de producto pendiente con Jesús, no de este código. Mientras siga colgada, CADA llamada que la necesita
 * (token, permiso de red, refresco, entrar...) espera por su cuenta hasta [RESTORE_TIMEOUT_MILLIS] y falla; no hay un
 * único tiempo compartido.
 *
 * Acotado también: el borrado y la destrucción de claves al cerrar ([drop]). Un borrado que no responde NO se
 * reintenta (se anota el cierre pendiente), mientras haya uno abandonado vivo no se lanza otro (cada uno retiene un
 * hilo de E/S), y entrar falla mientras quede alguno vivo, también si se abandonó cuando ya esperaba el candado.
 *
 * COMPORTAMIENTO con la E/S colgada (no es un defecto, pero hay que saberlo): mientras quede una E/S abandonada viva, o
 * la restauración no termine, la persona NO puede volver a entrar: cada toque de Google espera hasta
 * [RESTORE_TIMEOUT_MILLIS] y termina en «No se pudo entrar», y «Reintentar» devuelve `false` al instante. Nada mata el
 * hilo bloqueado: solo sale de ahí cuando vuelve la E/S o se reinicia la app (y si tras reiniciar el Keystore o el
 * disco siguen colgados, la restauración se cuelga otra vez). El mensaje que se le muestra a la persona es una
 * decisión de producto pendiente con Jesús (por ejemplo, «reinicia la app»); este código no lo decide.
 *
 * Peor caso real de [signOut], con la E/S colgada: unos 45 s (15 s de la restauración, 15 s del borrado y 15 s de la
 * nota) o unos 50 s si la restauración está bien y la revocación normal agota su callTimeout (20 s) antes de los dos
 * límites del borrado y la nota; más hasta 20 s si además se aplica en esa llamada la revocación de una sesión tardía.
 *
 * La escritura del archivo (entrar, confirmar los Términos, refrescar) NO tiene plazo mientras nadie quiera salir: el
 * `callTimeout` de OkHttp solo cubre la llamada HTTP, y una escritura lenta sigue valiendo. Quien quiere cerrar ESA
 * sesión no se queda detrás (C3-E-R1-02): si al mirar dos veces, con [stallCheckMillis] en medio, sigue parada la misma
 * escritura, la corta ([SessionWrite]) y cierra. El cierre queda pendiente ([closePending]) con sus barreras en disco; la
 * escritura cortada, al despertar, se deshace sola, y hasta entonces no se puede entrar: ni resucita la sesión ni pisa
 * la siguiente. Suma como mucho dos esperas (unos 10 s) al peor caso de arriba, más el turno de quien ya esperaba el
 * candado: se pide una sola vez, así que las consultas que lleguen después no se adelantan.
 *
 * [scope] DEBE despachar de verdad (como `Dispatchers.Default`): nunca `Dispatchers.Unconfined` ni `Main.immediate`. La
 * E/S acotada de [boundedIo] arranca en ese alcance y quien llama sigue hasta instalar el plazo; con un despachador que
 * ejecuta en línea, una E/S bloqueante volvería a correr en el hilo de quien llama antes del plazo y a retener el
 * candado (CAX-001). En las pruebas, un despachador en línea solo sirve con un `AuthBackend` que no bloquea.
 *
 * [state] se publica SOLO en [publisher]; en la app es el hilo principal (ver [createSupabaseSessionStore]), el mismo en
 * el que las pantallas abren cada sello ([ForAccount]) y entregan lo abierto sin suspenderse en medio. Así abrir con A y
 * entregar no se puede intercalar con la publicación de B desde otro hilo (CAX-003 de N6): mientras el principal entrega,
 * B espera; cuando B se publica, ninguna apertura con A está a medio entregar. Quien cambia la sesión espera (bajo el
 * candado) a que el principal la publique.
 * No tiene valor por defecto: quien lo construye elige el hilo a propósito (las pruebas sin principal, en línea).
 */
internal class SupabaseSessionStore(
    private val backend: AuthBackend,
    private val clock: Clock,
    private val scope: CoroutineScope,
    private val publisher: CoroutineDispatcher,
    private val publishLock: SessionPublishLock = SessionPublishLock(),
    private val stallCheckMillis: Long = STALL_CHECK_MILLIS,
) : SessionStore {
    private val mutex = Mutex()
    private val mutableState = MutableStateFlow<SessionState>(SessionState.Unknown)
    override val state: StateFlow<SessionState> = mutableState.asStateFlow()
    private val mutableTermsRequired = MutableStateFlow(false)
    override val termsRequired: StateFlow<Boolean> = mutableTermsRequired.asStateFlow()
    private val signIns = MutableStateFlow(0L)
    override val signInGeneration: StateFlow<Long> = signIns.asStateFlow()

    private var current: TokenSnapshot? = null

    // Para la red: el token solo sale hacia el registro de la aceptación mientras ésta esté pendiente O desconocida
    // (CAX-001). Distinto de [termsRequired], que es solo lo que muestra la puerta de la interfaz.
    private var termsRestricted = false

    // Solo la entrada nueva sin su 2xx: las peticiones en vuelo esperan a que baje (confirmar o cerrar la sesión).
    private val termsPending = MutableStateFlow(false)

    // La restauración ya se aplicó o se descartó. Se lee fuera del candado (awaitRestoration).
    @Volatile
    private var restored = false

    // Salir se impuso a una restauración que no respondía: si termina tarde, su sesión se revoca y se descarta.
    @Volatile
    private var discardLateRestoration = false

    // TODAS las operaciones de E/S que se abandonaron por tiempo y pueden seguir vivas (borrado, destrucción de claves,
    // nota de cierre): entrar las espera todas, porque cualquiera terminaría tarde sobre el archivo de la sesión nueva.
    private val abandonedIo = ConcurrentLinkedQueue<Deferred<*>>()

    // Se cortó una escritura y falta dejar las barreras del cierre: la única E/S que [drop] lanza con otra abandonada viva,
    // y una sola vez.
    @Volatile
    private var barriersOwed = false

    private val mutableClosePending = MutableStateFlow(false)
    override val closePending: StateFlow<Boolean> = mutableClosePending.asStateFlow()

    // Cuenta los cambios de sesión (entrar, refrescar, cerrar; restaurar al arrancar no cuenta): un refresh() que
    // esperaba el candado y ve que el contador cambió no repite la llamada, porque quien entró primero ya dejó la
    // sesión al día (o la cerró).
    private val generation = AtomicInteger()

    // La lectura del archivo cifrado corre FUERA del candado, una sola vez, en el alcance de la app: quien la espera
    // lo hace con tiempo límite y sin tener tomado el candado, así que una E/S colgada ya no bloquea a nadie para
    // siempre. Solo APLICAR el resultado (adoptar la sesión) pasa bajo el candado.
    private val restoration: Deferred<RestoreOutcome> = scope.async { readStored() }

    init {
        scope.launch {
            val outcome = restorationOutcome()
            mutex.withLock { applyRestoration(outcome) }
        }
    }

    override suspend fun accessToken(): String? {
        if (!awaitRestoration()) return null
        return mutex.withLock {
            restoreOnce()
            tokenLocked()
        }
    }

    // Restaurar, token y estado de aceptación bajo UN candado: una petición lanzada en el arranque en frío espera a
    // restaurar y decide con la aceptación ya conocida (CAX-001).
    override suspend fun accessGrant(): AccessGrant {
        // Sin saber si la aceptación está confirmada, la red falla en local (como con los Términos desconocidos, CA-AUT-13):
        // nada sale sin token y sin saber su estado.
        if (!awaitRestoration()) return AccessGrant(null, onlyForTermsAcceptance = true, termsPending = false)
        return mutex.withLock {
            restoreOnce()
            val token = tokenLocked()
            AccessGrant(
                token,
                onlyForTermsAcceptance = termsRestricted,
                termsPending = termsPending.value,
                // Sin token pero con la sesión conservada: Auth no se alcanzó (sin sesión, `current` es null).
                sessionUnreachable = token == null && current != null,
            )
        }
    }

    // La espera es FUERA del candado: confirmTerms y signOut lo necesitan para resolverla. Al despertar se vuelve a
    // evaluar con el candado, así que decide el estado vigente (confirmada: token; cerrada: sin token).
    override suspend fun awaitTermsResolution(): AccessGrant {
        termsPending.first { !it }
        return accessGrant()
    }

    private suspend fun tokenLocked(): String? {
        val snapshot = current
        return when {
            snapshot == null -> null
            snapshot.secondsLeft() > REFRESH_MARGIN_SECONDS -> snapshot.accessToken
            else -> refreshProactively(snapshot)
        }
    }

    override suspend fun refresh(): String? {
        if (!awaitRestoration()) return null
        val seen = generation.get()
        return mutex.withLock {
            restoreOnce()
            if (generation.get() != seen) current?.accessToken else refreshOrDrop()
        }
    }

    // Atado al token que recibió el 401 (CAX-002): la comprobación de «sigue siendo la sesión de ese token» y la decisión
    // de refrescar o cerrar ocurren bajo el MISMO candado. Si la persona salió y entró otra cuenta mientras tanto, ni se
    // refresca ni se cierra nada: se devuelve el token vigente (o `null` sin sesión) y quien llama decide con él.
    override suspend fun refresh(rejected: String): String? {
        if (!awaitRestoration()) return null
        return mutex.withLock {
            restoreOnce()
            val snapshot = current
            if (snapshot == null || snapshot.accessToken != rejected) snapshot?.accessToken else refreshOrDrop()
        }
    }

    override suspend fun signInWithGoogle(
        idToken: String,
        rawNonce: String,
        termsPending: Boolean,
    ): SignInResult {
        // Sin que la restauración (y todo borrado abandonado) termine de verdad no se puede entrar: una lectura vieja que
        // despierta después podría borrar la sesión nueva. «No se pudo entrar».
        if (!awaitIoSettled()) return SignInResult.Failed
        return mutex.withLock {
            try {
                restoreOnce()
                // Bajo el candado, y por eso atómico: todo borrado de `drop` corre dentro de él, así que aquí está
                // terminado o ya abandonado. Con uno abandonado vivo, escribir la sesión nueva lo dejaría borrarla o
                // destruir sus claves al despertar. (Refrescar y confirmar solo escriben con una sesión en memoria, y esa
                // sesión nace aquí, después de esta comprobación.)
                if (abandonedAlive()) return@withLock SignInResult.Failed
                val snapshot = backend.signInWithGoogle(idToken, rawNonce, termsPending)
                // Publicar, la generación y la marca de cierre van juntas y sin cancelación: `adopt` espera al hilo de
                // publicación, y cancelarse ahí dejaría la cuenta nueva publicada con el cierre anterior pendiente.
                withContext(NonCancellable) {
                    adopt(snapshot, entering = true)
                    // La sesión nueva reemplazó a la que quedó pendiente de cerrar (el archivo lo escribe el backend).
                    mutableClosePending.value = false
                }
                SignInResult.Success
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Cualquier fallo de Auth es «no se pudo entrar»; el detalle no sale (puede llevar datos de la cuenta).
                SignInResult.Failed
            }
        }
    }

    // Sin cancelación y bajo el mismo candado: la comprobación de la cuenta y la marca van de una vez.
    override suspend fun confirmTerms(accountId: String): Boolean =
        withContext(NonCancellable) {
            if (!awaitRestoration()) return@withContext false
            mutex.withLock {
                restoreOnce()
                if (current?.userId?.equals(accountId, ignoreCase = true) != true) return@withLock false
                // Sin plazo mientras nadie quiera salir; si quien cierra la corta, lanza y la aceptación no cuenta.
                backend.markTermsAccepted()
                mutableTermsRequired.value = false
                termsRestricted = false
                termsPending.value = false
                true
            }
        }

    // Salir siempre termina: ni esperar el candado ni restaurar ni revocar se cancelan a medias, porque una sesión
    // que sigue abierta tras «cerrar sesión» es peor que tardar (la revocación está acotada por el callTimeout).
    override suspend fun signOut() {
        withContext(NonCancellable) {
            // Salir no se puede negar: si la restauración no responde, se cierra lo que haya (nada en memoria) y, cuando
            // termine, su sesión se revoca en el servidor y se descarta (ver applyRestoration).
            if (!awaitRestoration()) discardLateRestoration = true
            withLockToClose {
                restoreOnce()
                try {
                    backend.signOut()
                } catch (_: Exception) {
                    // Sin red o sesión ya revocada: igual se cierra en el aparato.
                }
                drop()
            }
        }
    }

    // Bajo el mismo candado que entrar y refrescar: entre leer de quién es la sesión y cerrarla no cabe otra cuenta. Se
    // completa aunque se cancele quien llamó, como signOut.
    override suspend fun signOutIf(accountId: String): Boolean =
        withContext(NonCancellable) {
            if (!awaitRestoration()) return@withContext false
            withLockToClose(accountId) {
                restoreOnce()
                val owner = current?.userId
                if (owner == null || !owner.equals(accountId, ignoreCase = true)) return@withLockToClose false
                try {
                    backend.signOut()
                } catch (_: Exception) {
                    // Sin red o sesión ya revocada: igual se cierra en el aparato.
                }
                drop()
            }
        }

    // Mismo criterio que signOut: no se corta a medias. Sin llamada a Auth: solo el candado, la comprobación y drop().
    override suspend fun signOutLocally(accountId: String): Boolean =
        withContext(NonCancellable) {
            if (!awaitRestoration()) return@withContext false
            withLockToClose(accountId) {
                restoreOnce()
                if (current?.userId == accountId) {
                    drop()
                } else {
                    false
                }
            }
        }

    // Sin [mutex]: no espera a un refresco en curso ni lo retrasa. `current` solo cambia dentro de `publishLock`.
    override fun accountQuestion(accountId: String): AccountQuestion? {
        val snapshot = publishLock.withLock { current }?.takeIf { it.userId == accountId } ?: return null
        val question =
            object : AccountQuestion {
                override val expired: Boolean get() = snapshot.secondsLeft() <= 0

                override suspend fun ask(): AccountAnswer = backend.askAccount(snapshot)
            }
        return question.takeUnless { it.expired }
    }

    // El candado para cerrar. Se pide UNA vez: el candado es justo, y volver a pedirlo perdería el turno frente a las
    // consultas que siguen llegando. Mientras tanto, otra corrutina mira si lo retiene una escritura que no responde.
    private suspend fun <T> withLockToClose(
        account: String? = null,
        block: suspend () -> T,
    ): T =
        coroutineScope {
            val watch = launch { cutStalledWrite(account) }
            mutex.withLock {
                // Se la espera: ya con el candado, no puede cortar nada más.
                watch.cancelAndJoin()
                block()
            }
        }

    // Corta la escritura que siga parada tras dos miradas. Con [account], solo si la sesión abierta es la suya: cerrar la de
    // otra cuenta no puede estropear la que está abierta, y espera.
    private suspend fun cutStalledWrite(account: String?) {
        var seen: SessionWrite? = null
        while (true) {
            delay(stallCheckMillis)
            val write = backend.writeInFlight
            if (write != null && write === seen && isOpen(account)) {
                abandonedIo.add(write.job)
                barriersOwed = true
                write.cut()
            }
            seen = write
        }
    }

    private fun isOpen(account: String?): Boolean =
        account == null || publishLock.withLock { current }?.userId.equals(account, ignoreCase = true)

    // Lo que leyó la restauración: la sesión guardada y si quedó un cierre pendiente. No toca el estado del almacén.
    private class RestoreOutcome(
        val snapshot: TokenSnapshot?,
        val closePending: Boolean,
    )

    // Revoca la sesión tardía sin que la cancelación de quien llama (ya con `restored = true`) la corte a medias: no se
    // reintentaría. Dentro de NonCancellable la cancelación de quien llama no llega al `catch`; lo que se traga es solo
    // un fallo de la propia revocación (sin red o ya revocada).
    private suspend fun revokeLate(snapshot: TokenSnapshot) {
        withContext(NonCancellable) {
            try {
                backend.revoke(snapshot)
            } catch (_: Exception) {
                // Un solo intento: sin red o ya revocada.
            }
        }
    }

    // ¿Queda alguna E/S abandonada que siga viva? Saca de la lista las terminadas.
    private fun abandonedAlive(): Boolean {
        abandonedIo.removeAll { it.isCompleted }
        return abandonedIo.isNotEmpty()
    }

    // El borrado se abandonó por tiempo (y puede seguir vivo en su hilo): no se reintenta.
    private class IoTimeoutException : IOException("la E/S del archivo de sesión no responde")

    // La E/S del archivo falló sin abandonarse.
    private class IoStalledException : IOException("la E/S del archivo de sesión falló")

    private suspend fun readStored(): RestoreOutcome {
        val snapshot =
            try {
                backend.restore()
            } catch (e: CancellationException) {
                // Solo si ESTA corrutina se canceló sigue la cancelación; si no, es una restauración fallida.
                if (!currentCoroutineContext().isActive) throw e
                null
            } catch (_: Exception) {
                null
            }
        val closePending =
            try {
                backend.closePending()
            } catch (e: CancellationException) {
                if (!currentCoroutineContext().isActive) throw e
                false
            } catch (_: Exception) {
                false
            }
        return RestoreOutcome(snapshot, closePending)
    }

    // El resultado de la restauración. Si la corrutina de la restauración terminó cancelada (no quien llama), cuenta
    // como una restauración fallida: sin sesión. La cancelación de quien llama sí sigue (ensureActive).
    private suspend fun restorationOutcome(): RestoreOutcome =
        try {
            restoration.await()
        } catch (_: CancellationException) {
            currentCoroutineContext().ensureActive()
            RestoreOutcome(null, false)
        }

    // Espera a que la restauración termine, como mucho [RESTORE_TIMEOUT_MILLIS] y SIN tener el candado: si el Keystore o
    // el disco no responden, devuelve `false` y cada llamada sale por su camino de fallo de siempre. La restauración
    // sigue en su propia corrutina: si termina después, la próxima llamada ya la encuentra hecha y la sesión no se
    // pierde. Tras un cierre que no la esperó no hay nada que esperar (la sesión ya está cerrada).
    private suspend fun awaitRestoration(): Boolean {
        if (restored || discardLateRestoration) return true
        return withTimeoutOrNull(RESTORE_TIMEOUT_MILLIS) { restorationOutcome() } != null
    }

    // Lo que necesita entrar: la restauración TERMINADA (no basta con que un cierre la haya descartado) y sin borrados
    // abandonados que sigan vivos.
    private suspend fun awaitIoSettled(): Boolean =
        withTimeoutOrNull(RESTORE_TIMEOUT_MILLIS) {
            restorationOutcome()
            // Se espera cada tarea abandonada; las terminadas se sacan de la lista.
            while (abandonedAlive()) abandonedIo.firstOrNull { !it.isCompleted }?.join()
            true
        } ?: false

    // Bajo el candado y con la restauración ya terminada (ver [awaitRestoration]): aplica su resultado una sola vez.
    // Si un cierre se impuso y la restauración aún no terminó, no hay nada que aplicar: se aplicará (descartada) al final.
    private suspend fun restoreOnce() {
        if (restored) return
        if (discardLateRestoration && !restoration.isCompleted) return
        applyRestoration(restorationOutcome())
    }

    private suspend fun applyRestoration(outcome: RestoreOutcome) {
        if (restored) return
        restored = true
        val snapshot = outcome.snapshot
        if (discardLateRestoration) {
            // Una sesión que salir ya cerró no vuelve: se revoca en el servidor (el hilo tardío no pudo publicarla) y se tira.
            if (snapshot != null) revokeLate(snapshot)
            return
        }
        mutableClosePending.value = outcome.closePending
        if (snapshot != null) adopt(snapshot, countsAsChange = false) else publish(SessionState.SignedOut)
    }

    // Corre la E/S bloqueante en su propia corrutina y espera como mucho [RESTORE_TIMEOUT_MILLIS]: esperar dentro de
    // `withContext` no la cortaría (el hilo bloqueado no coopera). Si se agota, queda anotada (entrar la espera) y
    // falla con [IoStalledException]. Sin esto, un borrado colgado retendría el candado para siempre.
    // Los tres `throw` son tres salidas distintas (cancelación propia, tiempo agotado, fallo): no se pueden fundir.
    @Suppress("ThrowsCount")
    private suspend fun boundedIo(block: suspend () -> Unit) {
        // Arranque por defecto (despachado), NUNCA UNDISPATCHED: la E/S bloqueante corre en un hilo del despachador del
        // alcance y quien llama sigue hasta instalar el plazo y suspenderse. Con UNDISPATCHED el primer tramo (que puede ser
        // un `file.delete()` que no suspende, y con `io` igual al despachador del alcance `withContext(io)` no salta de hilo)
        // retendría el hilo y el candado antes de que el plazo existiera (CAX-001 de Codex).
        val job =
            scope.async {
                try {
                    block()
                    true
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    false
                }
            }
        val finished = withTimeoutOrNull(RESTORE_TIMEOUT_MILLIS) { job.await() }
        if (finished == null) {
            abandonedIo.add(job)
            throw IoTimeoutException()
        }
        if (!finished) throw IoStalledException()
    }

    // «Reintentar» tras un cierre fallido: vuelve a borrar lo guardado. Bajo el mismo candado y sin cancelarse a medias.
    override suspend fun retryClose(): Boolean =
        withContext(NonCancellable) {
            if (!awaitRestoration()) return@withContext false
            mutex.withLock {
                restoreOnce()
                if (!mutableClosePending.value) true else drop()
            }
        }

    // El token está por vencer. Una vez enviado el refresh token, Auth puede haberlo gastado: solo si el error prueba
    // que la petición nunca llegó a Auth (y el token aún no venció) se sigue con el token actual (si el servidor lo
    // rechaza, el 401 pasa por refresh()); cualquier otro fallo cierra la sesión y ese refresh token no se reenvía.
    // El refresco va en NonCancellable: si quien llamó se cancela, la respuesta igual se recoge y se adopta (acotado
    // por el callTimeout); la cancelación se propaga en la siguiente suspensión.
    private suspend fun refreshProactively(snapshot: TokenSnapshot): String? {
        val expired = snapshot.expiresAtEpochSeconds <= clock.instant().epochSecond
        return try {
            withContext(NonCancellable) { adopt(backend.refresh()).accessToken }
        } catch (e: CancellationException) {
            throw e
        } catch (_: SessionWriteStalledException) {
            // La cortó quien está cerrando esta sesión, que espera el candado: él la revoca y la cierra.
            null
        } catch (e: IOException) {
            if (e.neverReachedAuth()) {
                // La petición nunca llegó a Auth: el refresh token no se gastó. Con el token vigente se sigue con él; ya
                // vencido, no hay token utilizable ahora, pero la sesión se conserva para reintentar con red.
                if (expired) null else snapshot.accessToken
            } else {
                drop()
                null
            }
        } catch (_: Exception) {
            drop()
            null
        }
    }

    // Mismo criterio de cancelación que arriba: el refresco se completa aunque se cancele quien llamó.
    private suspend fun refreshOrDrop(): String? {
        if (current == null) return null
        return try {
            withContext(NonCancellable) { adopt(backend.refresh()).accessToken }
        } catch (e: CancellationException) {
            throw e
        } catch (_: SessionWriteStalledException) {
            null
        } catch (_: Exception) {
            drop()
            null
        }
    }

    private fun TokenSnapshot.secondsLeft(): Long = expiresAtEpochSeconds - clock.instant().epochSecond

    // Todo cambio de la cuenta visible corre en [publisher] (CAX-003 de N6) y, ya en ese hilo, dentro de `publishLock`
    // (CAX-001 de los avisos): son dos exclusiones distintas, contra las pantallas y contra el servicio de avisos. Solo
    // bajo `mutex` (orden: mutex → publishLock); lo de dentro es corto y no suspende. Se completa aunque quien llama se
    // cancele: una sesión adoptada y no publicada dejaría la UI en otra cuenta. Si el valor no cambia (un refresco de la
    // misma entrada), no salta de hilo.
    private suspend fun publish(
        next: SessionState,
        afterState: () -> Unit = {},
        change: () -> Unit = {},
    ) {
        val apply = {
            publishLock.withLock {
                change()
                if (leaves(mutableState.value, next)) publishLock.accountLeft()
                mutableState.value = next
                afterState()
            }
        }
        if (mutableState.value == next) apply() else withContext(NonCancellable + publisher) { apply() }
    }

    // ¿Lo que hubiera a la vista era de otra sesión? Restaurar la guardada al abrir la app no: sus avisos son suyos.
    private fun leaves(
        previous: SessionState,
        next: SessionState,
    ): Boolean = previous != next && !(previous == SessionState.Unknown && next is SessionState.SignedIn)

    // [entering] = entrar a una cuenta: sube `signInGeneration` DESPUÉS del estado (ver SessionStore.signInGeneration),
    // en el mismo bloque.
    private suspend fun adopt(
        snapshot: TokenSnapshot,
        countsAsChange: Boolean = true,
        entering: Boolean = false,
    ): TokenSnapshot {
        val next = SessionState.SignedIn(snapshot.userId, sessionEntry(snapshot.accessToken))
        publish(next, afterState = { if (entering) signIns.value += 1 }) {
            current = snapshot
            mutableTermsRequired.value = snapshot.termsUnknown
            termsRestricted = snapshot.termsUnknown || snapshot.termsPending
            termsPending.value = snapshot.termsPending
            if (countsAsChange) generation.incrementAndGet()
        }
        return snapshot
    }

    // Cuántas veces falló la limpieza local (solo el conteo, sin datos de la cuenta): quien la mire sabe que quedó
    // trabajo pendiente sin tener que leer nada personal.
    @Volatile
    internal var localClearFailures = 0
        private set

    // Se completa aunque la corrutina esté cancelada: dejar la sesión a medias cerrada es peor que tardar un poco.
    // Primero se borra lo local (memoria y archivo cifrado) y solo después se publica «sin sesión»: quien reacciona a
    // `SignedOut` (otra cuenta que entra) no puede ver todavía una sesión restaurable. Un fallo del borrado se
    // reintenta; `EncryptedSessionFile.delete` ya vacía el archivo y destruye las claves, así que solo si ni eso
    // pudo, el error de disco es el riesgo residual.
    // Devuelve `true` solo si lo guardado quedó borrado. Si se agotan los intentos, no hay sesión en memoria (nadie
    // recibe un token) pero tampoco se declara éxito: [closePending] sube y se dejan las barreras ([leaveBarriers]).
    //
    // LÍMITE EXACTO: el próximo arranque restaura la cuenta anterior si el proceso muere sin que NINGUNA de estas haya
    // llegado al disco: el borrado, el vaciado, la destrucción de la clave o la nota. O porque todas fallaron o no
    // respondieron, o porque murió antes (esperando el turno, la revocación o el disco). Con una sola basta, salvo que
    // una escritura cortada despierte y el proceso muera justo antes de que ella misma se deshaga. Que Auth haya
    // revocado la sesión NO cuenta: restaurar no le pregunta, y se vería abierta hasta que el servidor rechace el token o
    // toque refrescarlo. Cerrada, este proceso no entrega ningún token. [localClearFailures] cuenta los fallos.
    private suspend fun drop(): Boolean {
        publishLock.withLock {
            current = null
            mutableTermsRequired.value = false
            termsRestricted = false
            termsPending.value = false
            generation.incrementAndGet()
        }
        var cleared = false
        // Con una E/S abandonada viva no se lanza otra (cada una retiene un hilo de E/S): el cierre queda pendiente. Tras
        // cortar una escritura sí se dejan las barreras: sin ellas, morir ahora restauraría la sesión en el próximo arranque.
        val busy = abandonedAlive()
        withContext(NonCancellable) {
            if (busy && !barriersOwed) return@withContext
            barriersOwed = false
            cleared = !busy && clearStored()
            // Con una escritura cortada viva no vale `clear`, que quitaría la nota: lo guardado se quita aparte.
            if (!cleared) leaveBarriers(if (busy) CloseBarrier.entries else CloseBarrier.entries - CloseBarrier.Erase)
        }
        mutableClosePending.value = !cleared
        // «Sin sesión» se publica bajo `publishLock` (CAX-001): un aviso de la cuenta anterior o se pintó antes (y esta
        // publicación lo retira) o ya ve esta sesión cerrada y no se pinta.
        publish(SessionState.SignedOut)
        return cleared
    }

    private suspend fun clearStored(): Boolean {
        repeat(CLEAR_ATTEMPTS) {
            try {
                boundedIo { backend.clear() }
                return true
            } catch (_: IoTimeoutException) {
                // Un borrado que no responde no se repite (podría duplicar el que sigue vivo): se dejan las barreras.
                localClearFailures++
                return false
            } catch (_: Exception) {
                localClearFailures++
            }
        }
        return false
    }

    // La nota (el próximo arranque no restaura nada y vuelve a intentar borrar) y la destrucción de la clave (lo guardado ya
    // no se descifra), a la vez y cada una con su plazo: ninguna espera a la otra. La que no responda queda en
    // [abandonedIo], y entrar la espera: una clave destruida tarde no puede ser la de la sesión siguiente.
    private suspend fun leaveBarriers(barriers: List<CloseBarrier>) {
        localClearFailures +=
            coroutineScope {
                barriers.map { barrier -> async { leaveBarrier(barrier) } }.awaitAll().count { done -> !done }
            }
    }

    private suspend fun leaveBarrier(barrier: CloseBarrier): Boolean =
        try {
            boundedIo { backend.leave(barrier) }
            true
        } catch (_: IOException) {
            false
        }
}

// Prueban que el refresh token no salió del aparato: el nombre no resuelve, la conexión se rechaza, no hay ruta, o
// ([AuthNotReachedException]) la petición falló antes de empezar a escribirse, que cubre el timeout de CONEXIÓN con
// señal débil y el fallo de TLS. Un timeout de lectura, un corte a mitad o una respuesta ilegible no prueban nada: el
// servidor pudo haberlo recibido y rotado.
internal fun IOException.neverReachedAuth(): Boolean =
    this is AuthNotReachedException || this is UnknownHostException || this is ConnectException ||
        this is NoRouteToHostException

private const val CLEAR_ATTEMPTS = 3
private const val AUTH_CONNECT_TIMEOUT_SECONDS = 10L
private const val AUTH_IO_TIMEOUT_SECONDS = 15L
private const val AUTH_CALL_TIMEOUT_SECONDS = 20L

/**
 * Arma el almacén de sesión real: Auth por REST ([GoTrueAuthBackend]) con un cliente HTTP propio, sin el token de la
 * API, sin reintentos ni redirecciones, y la sesión cifrada en [file]. Lleva el mismo escudo que el cliente de la API
 * (`TindivoHttp.kt`): sin autenticadores (401 y 407) y con [RetryAfterShieldInterceptor], porque OkHttp reenvía solo
 * un 503 con `Retry-After: 0` y un refresh token solo vale una vez. La sesión se publica en [publisher], por defecto el
 * hilo principal: el de las pantallas que abren los sellos (CAX-003 de N6, ver [SupabaseSessionStore]).
 */
internal fun createSupabaseSessionStore(
    url: String,
    publishableKey: String,
    file: SessionFile,
    clock: Clock,
    scope: CoroutineScope,
    io: CoroutineDispatcher,
    publisher: CoroutineDispatcher = Dispatchers.Main.immediate,
    publishLock: SessionPublishLock = SessionPublishLock(),
): SessionStore {
    val client =
        OkHttpClient
            .Builder()
            .connectTimeout(AUTH_CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(AUTH_IO_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .writeTimeout(AUTH_IO_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .callTimeout(AUTH_CALL_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .authenticator(Authenticator.NONE)
            .proxyAuthenticator(Authenticator.NONE)
            .addNetworkInterceptor(RetryAfterShieldInterceptor())
            .build()
    val backend = GoTrueAuthBackend("${url.trimEnd('/')}/auth/v1/".toHttpUrl(), publishableKey, client, file, clock, io)
    return SupabaseSessionStore(backend, clock, scope, publisher, publishLock)
}
