package com.tindivo.customer.feature.deleteaccount

import com.tindivo.core.network.ApiResult
import com.tindivo.customer.di.ApplicationScope
import com.tindivo.customer.feature.AccountScopedData
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.cart.fingerprint
import com.tindivo.customer.feature.checkout.OrderAttemptLedger
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.signedInAccount
import com.tindivo.customer.support.GrowingWait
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

    /** Una etapa falló (disco): lo que falta queda apuntado y se retoma solo, y al abrir la app o entrar alguien. */
    Pending,
}

/** Cómo quedó anotado el borrado antes de pedirlo ([DeletedAccountCleanup.prepare]). */
enum class DeletionNote {
    New,

    /** Ya estaba anotado: hubo un intento anterior cuya respuesta no se supo. */
    Repeated,

    /** El disco no deja anotarlo: el borrado NO se pide. */
    Unwritable,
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
 * **La obligación es durable antes de lo irreversible.** El borrado se anota en [intents] ANTES de pedirlo ([prepare]); si
 * el disco no deja, no se pide. Con el 204 la nota pasa a confirmada (un byte en su sitio: también con el disco lleno) y,
 * además, la cuenta se apunta en [journal] (solo la cuenta, nunca la bolsa). Basta con que quede una de las dos.
 * - El servidor dijo que no la borró ([refused]): la nota se quita.
 * - No se supo (se perdió la respuesta, un 401, murió el proceso): queda como duda. Una duda NUNCA limpia nada: la cuenta
 *   puede seguir viva. Se quita si esa misma cuenta vuelve a entrar, que prueba que vive (a quien se borró y vuelve, Auth
 *   le da otro identificador), y se limpia si un borrado posterior la confirma.
 *
 * Si una etapa falla, las demás se intentan igual, nada sale como excepción y la cuenta queda pendiente. Se retoma sola,
 * con esperas crecientes que no se agotan mientras quede algo (hasta media hora entre una y otra), y también al arrancar
 * ([start]), al volver a primer plano ([onForeground]) y cuando alguien entra. Las etapas de la cuenta y el primer paso de
 * la bolsa son solo suyos y se repiten sin riesgo.
 * La bolsa sin dueño se intenta vaciar solo en el mismo proceso que confirmó el borrado, con la condición de arriba; si
 * ahí falla, se conserva: no hay forma durable de demostrar que nadie entró entre un proceso y otro, así que tras
 * reabrir la app esa bolsa no se toca (un registro escrito por una versión anterior con su bolsa se retoma igual, sin
 * ella). La repuesta con «Volver a pedir» y la que intentó enviar sí se borran al retomar: la cuenta está grabada en ellas.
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
        private val intents: DeletionIntents,
        @ApplicationScope private val scope: CoroutineScope,
    ) {
        // Cuenta borrada → bolsa por vaciar en este proceso (o null). Solo se toca con [mutex].
        private val pending = mutableMapOf<String, CartTarget?>()
        private val mutex = Mutex()
        private var journalLoaded = false
        private var intentsLoaded = false

        // Borrados pedidos cuya respuesta no se sabe → la generación con la que se pidieron. Solo se toca con [mutex].
        private val doubts = mutableMapOf<String, Long>()
        private val firstGeneration = sessionStore.signInGeneration.value

        // Cuentas borradas a las que les falta alguna de sus dos anotaciones. Solo se toca con [mutex].
        private val unsaved = mutableSetOf<String>()
        private var retry: Job? = null

        /** La bolsa de huella [fingerprint] (o la que haya, si `null`), mientras la generación siga en [generation]. */
        private data class CartTarget(
            val fingerprint: String?,
            val generation: Long,
        )

        /**
         * Anota que [accountId], con la generación [generation], va a pedir su borrado. Con [DeletionNote.Unwritable] no
         * hay que pedirlo: nada durable garantizaría la limpieza.
         */
        suspend fun prepare(
            accountId: String,
            generation: Long,
        ): DeletionNote =
            withContext(NonCancellable) {
                mutex.withLock {
                    val opened = attempt { intents.open(accountId) }
                    if (opened.isSuccess) doubts[accountId] = generation
                    when (opened.getOrNull()) {
                        true -> DeletionNote.New
                        false -> DeletionNote.Repeated
                        null -> DeletionNote.Unwritable
                    }
                }
            }

        /** La cuenta [accountId] sigue viva (o su borrado no llegó a pedirse): su nota se quita y nada suyo se toca. */
        suspend fun refused(accountId: String) {
            withContext(NonCancellable) { mutex.withLock { forgetDoubt(accountId) } }
        }

        // Si el disco no deja quitarla, sigue siendo una duda: no limpia nada.
        private suspend fun forgetDoubt(accountId: String) {
            if (attempt { intents.discard(accountId) }.isSuccess) doubts.remove(accountId)
        }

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
                    doubts.remove(accountId)
                    if (!record(accountId)) unsaved += accountId
                    val done = runStages(accountId)
                    retryWhilePending()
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

        /** La app volvió a primer plano: si queda algo, no se espera al siguiente reintento. */
        fun onForeground() {
            scope.launch {
                sessionStore.state.first { it != SessionState.Unknown }
                if (mutex.withLock { somethingLeft() }) resume()
            }
        }

        /** Una pasada entera (se repite sin riesgo): lee lo apuntado, quita las dudas resueltas y retoma lo pendiente. */
        internal suspend fun resume() {
            withContext(NonCancellable) {
                mutex.withLock {
                    pass()
                    retryWhilePending()
                }
            }
        }

        // Con [mutex].
        private suspend fun pass() {
            loadRecords()
            forgetDoubtOfWhoEntered()
            // Lo guardado de la sesión que no se pudo borrar solo lo vuelve a intentar quien lo pide.
            if (pending.isNotEmpty() && sessionStore.closePending.value) attempt { sessionStore.retryClose() }
            pending.keys.toList().forEach { runStages(it) }
        }

        private fun somethingLeft(): Boolean = pending.isNotEmpty() || !journalLoaded || !intentsLoaded

        // Que la misma cuenta entre DESPUÉS de pedir su borrado prueba que no se borró. La generación se lee antes que el
        // estado (ver SessionStore.signInGeneration).
        private suspend fun forgetDoubtOfWhoEntered() {
            val generation = sessionStore.signInGeneration.value
            val entered = sessionStore.signedInAccount() ?: return
            val askedAt = doubts[entered] ?: return
            if (generation > askedAt) forgetDoubt(entered)
        }

        /**
         * Apunta que [accountId] ya no existe. Las dos anotaciones, cada una por su lado, sin la bolsa (no se retoma en
         * otro proceso, ver la clase). Para no perder la obligación basta con una; devuelve si quedaron las dos: si no, se
         * vuelve a intentar al final de cada pasada.
         */
        private suspend fun record(accountId: String): Boolean {
            val confirmed = attempt { intents.confirm(accountId) }.isSuccess
            val noted =
                attempt {
                    journal.update { entries ->
                        entries.filter { it.accountId != accountId } + PendingCleanup(accountId)
                    }
                }.isSuccess
            return confirmed && noted
        }

        // Quita las dos anotaciones. Mientras quede una, la cuenta sigue pendiente (repetir sus etapas no hace daño).
        private suspend fun forgetRecords(accountId: String): Boolean {
            val journalDone =
                attempt { journal.update { entries -> entries.filter { it.accountId != accountId } } }.isSuccess
            val intentDone = attempt { intents.discard(accountId) }.isSuccess
            return journalDone && intentDone
        }

        // Mientras quede algo, otra pasada tras cada espera. Decidir que ya no queda nada y soltar el bucle van juntos bajo
        // [mutex]: lo que se añada después arranca otro. Con [mutex].
        private fun retryWhilePending() {
            if (retry?.isActive == true || !somethingLeft()) return
            retry =
                scope.launch {
                    val waits = GrowingWait(FIRST_RETRY_MILLIS, MAX_RETRY_MILLIS, RETRY_FACTOR)
                    do {
                        delay(waits.next())
                        val left =
                            withContext(NonCancellable) {
                                mutex.withLock {
                                    pass()
                                    somethingLeft().also { if (!it) retry = null }
                                }
                            }
                    } while (left)
                }
        }

        // Lo guardado de un proceso anterior: solo las etapas de la cuenta. Su bolsa, si la trae (versión anterior), se
        // ignora: nada durable prueba que nadie entró desde entonces. Lo que no se pueda leer se lee en la siguiente pasada.
        private suspend fun loadRecords() {
            if (!journalLoaded) {
                attempt { journal.read() }.onSuccess { stored ->
                    journalLoaded = true
                    stored.forEach { entry -> resumeLater(entry.accountId) }
                }
            }
            if (!intentsLoaded) {
                attempt { intents.read() }.onSuccess { stored ->
                    intentsLoaded = true
                    stored.forEach { intent ->
                        when {
                            intent.confirmed -> resumeLater(intent.accountId)
                            intent.accountId !in doubts -> doubts[intent.accountId] = firstGeneration
                        }
                    }
                }
            }
        }

        private fun resumeLater(accountId: String) {
            if (accountId !in pending) pending[accountId] = null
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
                unsaved.remove(accountId)
                if (forgetRecords(accountId)) pending.remove(accountId)
            } else if (accountId in unsaved && record(accountId)) {
                unsaved.remove(accountId)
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

// 1 s, 5 s, 25 s, 2 min, 10 min y, desde ahí, cada media hora: un tropiezo del disco se resuelve en los primeros, uno lleno
// puede tardar, y una pasada cada tanto con la app abierta no gasta batería.
private const val FIRST_RETRY_MILLIS = 1_000L
private const val MAX_RETRY_MILLIS = 1_800_000L
private const val RETRY_FACTOR = 5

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
