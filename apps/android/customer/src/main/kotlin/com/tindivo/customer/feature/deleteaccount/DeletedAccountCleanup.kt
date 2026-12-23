package com.tindivo.customer.feature.deleteaccount

import com.tindivo.core.network.ApiResult
import com.tindivo.customer.di.ApplicationScope
import com.tindivo.customer.feature.AccountScopedData
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.cart.fingerprint
import com.tindivo.customer.feature.checkout.OrderAttemptLedger
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.support.ReviewPromptStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.cancellation.CancellationException

/**
 * `DELETE /customer/account` para [accountId]: en la app es `CustomerRepository.deleteAccount`, que solo deja salir la
 * petición con el token de esa cuenta y no la reintenta sola.
 */
fun interface AccountDeleter {
    suspend fun delete(accountId: String): ApiResult<Unit>
}

/** Cómo terminó [DeletedAccountCleanup.clean]. */
enum class CleanupOutcome {
    /** Todo lo de la cuenta se soltó y el aparato sigue siendo suyo (nadie entró). */
    Done,

    /** Alguien entró entretanto: no se tocó nada que pudiera ser suyo. */
    NotMine,

    /** Una etapa falló (disco): lo que falta queda apuntado y se retoma al siguiente arranque o entrada. */
    Pending,
}

/**
 * Lo que la app guarda de una cuenta ya borrada en el servidor, y cómo se suelta, en etapas independientes:
 *
 * - la sesión ([SessionStore.signOutLocally]): solo si sigue siendo la de esa cuenta, sin llamar a Auth. Va primero:
 *   cerrada la sesión, ninguna pantalla empieza otro envío a nombre de esa cuenta, así que lo que se olvida después
 *   no lo vuelve a escribir nadie (un envío que ya había empezado termina antes de que se olvide su clave);
 * - el intento de pedido del checkout de esa cuenta ([OrderAttemptLedger.forgetAccount]): es solo suyo, se quita
 *   siempre;
 * - la marca de la pregunta de reseña ([ReviewPromptStore.forgetAccount]): también solo suya;
 * - lo que otras features guardan a nombre de esa cuenta ([AccountScopedData]): hoy, el intento de Tindivo Entregas
 *   (`tindivo_courier_ledger.json`), solo suyo y después de que termine un envío suyo en curso; y las capturas de pago
 *   que no se sabe si llegaron (`tindivo_proof_doubts.json`), que con la sesión cerrada ya no se vuelven a anotar;
 * - la bolsa, en dos pasos. Primero [CartStore.purgeOwnedBy]: la bolsa repuesta con «Volver a pedir», y la que esa cuenta
 *   intentó enviar (su reserva lleva el identificador), son de la cuenta y se borran siempre, también al retomar en otro
 *   proceso y aunque entretanto haya entrado otra persona. Después
 *   [CartStore.clearIf], para la bolsa sin dueño, que es del aparato, no de una cuenta: se vacía solo si nadie entró
 *   desde que se confirmó el borrado ([SessionStore.signInGeneration]), comprobado DENTRO de la escritura, y solo si es
 *   la misma bolsa que había al borrar (su huella).
 *
 * Antes de empezar se apunta en [journal] la cuenta (solo la cuenta, nunca la bolsa). Si una etapa falla, las demás se
 * intentan igual, nada sale como excepción y la cuenta queda pendiente: [start] la retoma al arrancar la app y cada vez
 * que alguien entra. Las etapas de la cuenta y el primer paso de la bolsa son solo suyos y se repiten sin riesgo.
 * La bolsa sin dueño se intenta vaciar solo en el mismo proceso que confirmó el borrado, con la condición de arriba; si
 * ahí falla, se conserva: no hay forma durable de demostrar que nadie entró entre un proceso y otro, así que tras
 * reabrir la app esa bolsa no se toca (un registro escrito por una versión anterior con su bolsa se retoma igual, sin
 * ella). La repuesta con «Volver a pedir» y la que intentó enviar sí se borran al retomar: la cuenta está grabada en ellas.
 *
 * Si no se pudo apuntar la cuenta y además quedó algo por soltar, lo pendiente estaría solo en memoria y moriría con el
 * proceso: se intenta apuntar otra vez al terminar cada pasada y, si tampoco, se retoma sola con esperas crecientes.
 *
 * Lo demás que depende de la cuenta vive en memoria (ViewModels) y se suelta al ver la sesión cerrada.
 */
@Singleton
class DeletedAccountCleanup
    @Inject
    constructor(
        private val cartStore: CartStore,
        private val ledger: OrderAttemptLedger,
        private val reviewPrompt: ReviewPromptStore,
        private val accountData: Set<@JvmSuppressWildcards AccountScopedData>,
        private val sessionStore: SessionStore,
        private val journal: PendingCleanupJournal,
        @ApplicationScope private val scope: CoroutineScope,
    ) {
        // Cuenta borrada → bolsa por vaciar en este proceso (o null). Solo se toca con [mutex].
        private val pending = mutableMapOf<String, CartTarget?>()
        private val mutex = Mutex()
        private var journalLoaded = false

        // Cuentas pendientes que el diario no aceptó todavía. Solo se toca con [mutex].
        private val unsaved = mutableSetOf<String>()
        private var journalRetry: Job? = null

        /** La bolsa de huella [fingerprint] (o la que haya, si `null`), mientras la generación siga en [generation]. */
        private data class CartTarget(
            val fingerprint: String?,
            val generation: Long,
        )

        /**
         * Suelta lo local de [accountId], cuyo borrado se confirmó con la generación [generation]. No se corta a medias
         * ni lanza: un fallo de una etapa deja la cuenta pendiente ([CleanupOutcome.Pending]).
         */
        suspend fun clean(
            accountId: String,
            generation: Long,
        ): CleanupOutcome =
            withContext(NonCancellable) {
                mutex.withLock {
                    // Si no se pudo leer la bolsa, se vacía la que haya (con la misma condición de que nadie entró).
                    val read = attempt { cartStore.current()?.fingerprint() }
                    val target =
                        when {
                            read.isFailure -> CartTarget(null, generation)
                            read.getOrNull() == null -> null
                            else -> CartTarget(read.getOrNull(), generation)
                        }
                    pending[accountId] = target
                    // Sin la bolsa: la bolsa no se retoma en otro proceso (ver la clase).
                    if (!saveInJournal(accountId)) unsaved += accountId
                    val done = runStages(accountId)
                    when {
                        !isDeviceOf(accountId, generation) -> CleanupOutcome.NotMine
                        done -> CleanupOutcome.Done
                        else -> CleanupOutcome.Pending
                    }
                }
            }

        /**
         * Retoma lo pendiente al arrancar (cuando ya se leyó la sesión guardada) y cada vez que alguien entra. Una bolsa
         * apuntada en este proceso no se vacía tras una entrada: su condición ([isDeviceOf]) ya no se cumple.
         */
        fun start() {
            scope.launch {
                var seen = sessionStore.signInGeneration.value
                sessionStore.state.first { it != SessionState.Unknown }
                resume()
                sessionStore.signInGeneration.collect { generation ->
                    if (generation != seen) {
                        seen = generation
                        resume()
                    }
                }
            }
        }

        /** Lo que [start] hace en cada paso. */
        internal suspend fun resume() {
            withContext(NonCancellable) {
                mutex.withLock {
                    loadJournal()
                    pending.keys.toList().forEach { runStages(it) }
                }
            }
        }

        private suspend fun saveInJournal(accountId: String): Boolean =
            attempt {
                journal.update { entries -> entries.filter { it.accountId != accountId } + PendingCleanup(accountId) }
            }.isSuccess

        // Vuelve a hacer la pasada entera (se repite sin riesgo) hasta que no quede nada pendiente solo en memoria.
        private fun retryJournalLater() {
            if (journalRetry?.isActive == true) return
            journalRetry =
                scope.launch {
                    var wait = FIRST_JOURNAL_RETRY_MILLIS
                    repeat(JOURNAL_RETRIES) {
                        delay(wait)
                        resume()
                        if (mutex.withLock { unsaved.isEmpty() }) return@launch
                        wait *= JOURNAL_RETRY_FACTOR
                    }
                }
        }

        // Lo guardado de un proceso anterior: solo las etapas de la cuenta. Su bolsa, si la trae (versión anterior), se
        // ignora: nada durable prueba que nadie entró desde entonces.
        private suspend fun loadJournal() {
            if (journalLoaded) return
            val stored = attempt { journal.read() }.getOrNull() ?: return
            journalLoaded = true
            stored.forEach { entry ->
                if (entry.accountId !in pending) pending[entry.accountId] = null
            }
        }

        // Las cinco etapas, cada una por su lado. Devuelve si no queda nada pendiente de [accountId]. Con [mutex].
        private suspend fun runStages(accountId: String): Boolean {
            // Primero la sesión: cerrada, nadie empieza otro envío de esa cuenta que reescriba lo que se olvida abajo.
            // `false` es «no era la sesión de esta cuenta» (nada que cerrar) o «no se pudo borrar lo guardado»: solo lo
            // segundo deja la cuenta pendiente, y lo dice `closePending`.
            val sessionDone =
                attempt { sessionStore.signOutLocally(accountId) }
                    .map { closed -> closed || !sessionStore.closePending.value }
                    .getOrDefault(false)
            val ledgerDone = attempt { ledger.forgetAccount(accountId) }.isSuccess
            // La marca de «ya respondí la reseña» es de esa cuenta: se va con ella.
            val reviewDone = attempt { reviewPrompt.forgetAccount(accountId) }.isSuccess
            // Lo que otras features guardan a nombre de esa cuenta (Entregas, capturas inciertas): cada una por su lado.
            val accountDataDone =
                accountData
                    .map { data ->
                        attempt { data.forgetAccount(accountId) }.isSuccess
                    }.all { it }
            // La bolsa repuesta por esta cuenta es suya: se borra siempre, sin mirar la sesión ni si hay bolsa apuntada.
            val purged = attempt { cartStore.purgeOwnedBy(accountId) }.isSuccess
            val target = pending[accountId]
            // Los dos pasos por separado: que uno falle no impide intentar el otro en esta misma pasada.
            val cleared =
                target == null ||
                    attempt {
                        cartStore.clearIf(target.fingerprint) { isDeviceOf(accountId, target.generation) }
                    }.isSuccess
            // Vaciada o no (porque ya no era de esa cuenta): la bolsa sin dueño no se vuelve a intentar.
            if (cleared) pending[accountId] = null
            val done = ledgerDone && reviewDone && accountDataDone && sessionDone && purged && cleared
            if (done) {
                pending.remove(accountId)
                unsaved.remove(accountId)
                attempt { journal.update { entries -> entries.filter { it.accountId != accountId } } }
            } else if (accountId in unsaved) {
                if (saveInJournal(accountId)) unsaved.remove(accountId) else retryJournalLater()
            }
            return done
        }

        // Nadie entró desde [generation] y la sesión es de [accountId] o está cerrada. Primero la generación (ver
        // SessionStore.signInGeneration).
        private fun isDeviceOf(
            accountId: String,
            generation: Long,
        ): Boolean {
            val current = sessionStore.signInGeneration.value
            val session = sessionStore.state.value
            val owned = session is SessionState.SignedOut || (session as? SessionState.SignedIn)?.userId == accountId
            return current == generation && owned
        }
    }

// 1 s, 5 s, 25 s, 2 min y 10 min: un tropiezo del disco se resuelve en los primeros; un disco lleno puede tardar.
private const val JOURNAL_RETRIES = 5
private const val FIRST_JOURNAL_RETRY_MILLIS = 1_000L
private const val JOURNAL_RETRY_FACTOR = 5

// Un fallo de disco (o cualquier otro) de una etapa se queda en el resultado: no corta las demás ni sale como
// excepción. La cancelación sí se propaga (KT-5).
@Suppress("TooGenericExceptionCaught")
private inline fun <T> attempt(block: () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Result.failure(e)
    }
