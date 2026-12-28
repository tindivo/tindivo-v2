package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.customer.feature.cart.Cart
import com.tindivo.customer.feature.cart.fingerprint
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** Qué pasó con un intento de crear el pedido, visto desde la clave. */
enum class AttemptOutcome {
    /** 201: el pedido existe. */
    Created,

    /**
     * 4xx, o un 409 `conflict` de motivo conocido: el servidor contestó que no. No prueba que un envío ANTERIOR con la
     * misma clave no creara el pedido.
     */
    Rejected,

    /** 409 `idempotency_conflict`: la clave ya se usó, es decir, el pedido con esa clave ya existe. */
    KeyConflict,

    /** Error de red, 5xx, 408, 429, otro 409 `conflict` o respuesta ilegible: el servidor pudo crear el pedido. */
    Unknown,
}

/**
 * Traduce el resultado de `POST /customer/orders` a [AttemptOutcome]. Un error cuyo estado no se conoce (un `code` que
 * esta versión no sabe leer, o un cuerpo ilegible) cuenta como [AttemptOutcome.Unknown].
 */
fun ApiResult<*>.toAttemptOutcome(): AttemptOutcome =
    when (this) {
        is ApiResult.Success -> AttemptOutcome.Created
        is ApiResult.Failure -> error.toAttemptOutcome()
    }

internal fun AppError.toAttemptOutcome(): AttemptOutcome =
    when (this) {
        is AppError.UpgradeRequired -> AttemptOutcome.Rejected
        is AppError.Network -> AttemptOutcome.Unknown
        is AppError.Unknown -> AttemptOutcome.Unknown
        is AppError.Known -> known()
    }

private fun AppError.Known.known(): AttemptOutcome =
    when {
        code == ApiErrorCode.IdempotencyConflict -> AttemptOutcome.KeyConflict

        // 409 `conflict` son dos cosas: un «no» del servidor (local cerrado, sin confirmar, pago sin resolver…) o la
        // misma petición con esa clave aún en proceso (idempotency.ts). Solo un motivo conocido es un «no»; con
        // cualquier otro, y con 429 y 408 (el servidor no llegó a decidir), el pedido puede existir o estar creándose.
        code == ApiErrorCode.Conflict -> if (isKnownRefusal()) AttemptOutcome.Rejected else AttemptOutcome.Unknown

        code == ApiErrorCode.RateLimited || status in UNDECIDED_STATUSES -> AttemptOutcome.Unknown

        status in CLIENT_ERRORS -> AttemptOutcome.Rejected

        else -> AttemptOutcome.Unknown
    }

/**
 * Los 409 `conflict` de `POST /customer/orders` que rechazan antes de crear nada y no llevan `reason` (el primero ya la
 * lleva, pero un servidor anterior no la manda). Son los textos de la ruta (`customer/orders/route.ts`); si allí cambia uno,
 * aquí vuelve a contar como duda, que es lo seguro.
 */
private val REFUSAL_DETAILS =
    listOf(
        "Este restaurante no está disponible para recibir pedidos.",
        "El restaurante está cerrado ahora.",
        "El restaurante todavía no ha confirmado que atiende hoy.",
        "Este negocio no acepta pedidos con delivery.",
        "Este negocio no acepta recojo en local.",
    )

private fun AppError.Known.isKnownRefusal(): Boolean =
    isRejectionReason(reason) || (reason == null && REFUSAL_DETAILS.any { detail.orEmpty().startsWith(it) })

private const val FIRST_CLIENT_ERROR = 400
private const val LAST_CLIENT_ERROR = 499
private const val REQUEST_TIMEOUT = 408
private const val TOO_MANY_REQUESTS = 429
private val UNDECIDED_STATUSES = setOf(REQUEST_TIMEOUT, TOO_MANY_REQUESTS)
private val CLIENT_ERRORS = FIRST_CLIENT_ERROR..LAST_CLIENT_ERROR

private const val MILLIS_PER_MINUTE = 60_000L
private const val MILLIS_PER_DAY = 86_400_000L

/**
 * Cuánto puede seguir en vuelo un envío cuya respuesta no llegó. Tiene que superar lo que el servidor deja vivir una
 * petición: `POST /customer/orders` no fija `maxDuration`, así que rige el máximo por defecto de Vercel (300 s), y
 * un `not_found` antes de ese plazo no prueba que la petición no vaya a crear el pedido. Si la API fija un
 * `maxDuration` menor, esta ventana puede bajar, nunca por debajo de ese valor más un margen.
 */
const val DEFAULT_FLIGHT_WINDOW_MS = 6 * MILLIS_PER_MINUTE

/** El servidor guarda la fila de idempotencia 7 días; pasados 6 una consulta ya no prueba nada. */
const val DEFAULT_RETENTION_LIMIT_MS = 6 * MILLIS_PER_DAY

/**
 * El registro de intentos de pedido (CLI-6). Una clave es lo único que permite recuperar un pedido cuya respuesta se
 * perdió, y `creation_idempotency` se escribe en la MISMA transacción que el pedido: una fila vigente prueba que se
 * creó. Por eso la regla es una sola: **la clave solo cambia tras un «creado» confirmado**.
 *
 * - **Un intento por cuenta**, en [store]. Ninguna operación de una cuenta toca la de otra y cerrar sesión no borra
 *   nada. El `accountId` es el del usuario autenticado al empezar; los resultados atrasados se aplican solo si la
 *   clave sigue siendo la que se envió.
 * - Antes de enviar se guarda [AttemptPhase.InFlight] con la hora. Si el proceso muere, al reabrir cuenta como
 *   incierto. El [Mutex] de la cuenta cubre leer, marcar, enviar y aplicar el resultado: otro `place` de la misma
 *   cuenta espera.
 * - Un rechazo (401, 422, 426…), un cambio de bolsa o un error de red **conservan** la clave: ninguno prueba que un
 *   envío anterior no creara el pedido. Reenviar con otra bolsa es seguro solo cuando [lookup] dice `not_found`.
 * - Con un intento incierto, `place` primero consulta [lookup]. `created` depende de cómo esté ese pedido (A-1): si ya
 *   se cerró, se olvida el intento y se envía el nuevo con una clave NUEVA, sin abrir el viejo ni tocar la bolsa; si
 *   sigue en curso y es el de esta bolsa, [PlaceResult.AlreadyCreated] sin enviar; si es el de otra bolsa,
 *   [PlaceResult.EarlierOrderArrived], y si no consta cómo está, [PlaceResult.NeedsReconciliation], en los dos casos
 *   sin tocar la bolsa. `not_found` reenvía con la MISMA clave,
 *   salvo que un envío anterior aún pueda estar en vuelo ([flightWindowMs]); `unknown` devuelve
 *   [PlaceResult.NeedsReconciliation].
 * - Pasados [retentionLimitMs] la consulta ya no prueba nada: [PlaceResult.NeedsReconciliation].
 * - Si el archivo se pierde (corrupto, versión desconocida o una clave ilegible en CUALQUIER cuenta), `place` devuelve
 *   [PlaceResult.NeedsReconciliation] para cualquier cuenta hasta [acknowledgeReconciled]. Es la única vía para tener
 *   una clave nueva sin un `created`, y solo la UI la llama, tras enseñar «Mis pedidos» y obtener una confirmación
 *   explícita de la persona.
 *
 * - **El pedido creado se consume antes de olvidarse.** Cuando se sabe que el pedido existe (201, `created` de la
 *   consulta o `created` tras un `idempotency_conflict`), `place` llama a `onCreated` con la huella de la bolsa que lo
 *   creó, y solo si consta que fue la de ahora ([Attempt.earlierFingerprints], A-2); después olvida el intento, ambos
 *   sin poder cancelarse. Si `onCreated` lanza `IOException`, el intento NO se olvida y la excepción sale de `place`:
 *   el siguiente `place` consulta, recibe `created` y reintenta `onCreated`. Así nunca queda una
 *   bolsa viva sin constancia de que ya generó un pedido.
 *
 * Esto SE APARTA DE LA WEB a propósito: allí un rechazo o un `idempotency_conflict` regeneran la clave y reintentan
 * solos, y eso puede duplicar un pedido que sí se creó.
 *
 * En la app, [lookup] es [ApiAttemptLookup] (`GET /customer/orders/attempts/{key}`): ante cualquier duda responde
 * `unknown`, y lo seguro es no reenviar.
 *
 * @param clock milisegundos desde la época; se inyecta para fijar el tiempo en las pruebas.
 * @param newKey de dónde sale una clave nueva; se inyecta para fijarla en las pruebas.
 */
class OrderAttemptLedger(
    private val store: LedgerStore,
    private val lookup: AttemptLookup,
    private val clock: () -> Long = System::currentTimeMillis,
    private val newKey: () -> UUID = UUID::randomUUID,
    private val flightWindowMs: Long = DEFAULT_FLIGHT_WINDOW_MS,
    private val retentionLimitMs: Long = DEFAULT_RETENTION_LIMIT_MS,
) {
    private val storeMutex = Mutex()
    private val accountLocks = ConcurrentHashMap<String, Mutex>()

    /**
     * Intenta crear el pedido de [cart] para [accountId] (el usuario autenticado al empezar). [send] recibe la clave y
     * devuelve el resultado de `POST /customer/orders`.
     *
     * Una llamada mientras otra de la misma cuenta está en curso no espera: devuelve [PlaceResult.Busy] sin leer, sin
     * enviar y sin tocar el registro. Un pedido nuevo después de un [PlaceResult.Created] es una decisión nueva de la UI.
     *
     * [onCreated] recibe la huella de la bolsa del intento que creó el pedido y corre ANTES de olvidarlo (ver arriba).
     * Puede lanzar [java.io.IOException]: en ese caso el intento queda guardado y la excepción sale de aquí.
     */
    suspend fun <T> place(
        accountId: String,
        cart: Cart,
        onCreated: suspend (String) -> Unit,
        send: suspend (UUID) -> ApiResult<T>,
    ): PlaceResult<T> {
        val lock = accountLocks.getOrPut(accountId) { Mutex() }
        if (!lock.tryLock()) return PlaceResult.Busy
        try {
            return when (val gate = prepare(accountId, cart, onCreated)) {
                is Gate.Stop -> gate.result
                is Gate.Send -> settle(accountId, gate, send(gate.key), cart.fingerprint(), onCreated)
            }
        } finally {
            lock.unlock()
        }
    }

    /**
     * Mira en qué quedó un envío sin respuesta, con las mismas reglas que [place] y sin enviar nunca. Solo con
     * [EarlierOrder.Arrived] cambia algo: consume la bolsa y olvida el intento. Es para cuando no se puede enviar todavía
     * (cambió el total) y aun así ese pedido manda (C1C-002). Con el registro perdido no consta ningún envío: es
     * [EarlierOrder.None], y el siguiente [place] lleva a «Mis pedidos».
     */
    suspend fun openEarlier(
        accountId: String,
        cart: Cart,
        onCreated: suspend (String) -> Unit,
    ): EarlierOrder {
        val lock = accountLocks.getOrPut(accountId) { Mutex() }
        if (!lock.tryLock()) return EarlierOrder.Unknown
        try {
            val ledger = store.read()
            val readable = !ledger.hasInvalidKey() && (!ledger.lost || accountId in ledger.acknowledged)
            val attempt = ledger.attempts[accountId]?.takeIf { readable && it.possibleCreators().isNotEmpty() }
            val key = attempt?.key?.toUuidOrNull()
            return if (key == null) {
                EarlierOrder.None
            } else {
                settleEarlier(accountId, key, attempt, cart.fingerprint(), onCreated)
            }
        } finally {
            lock.unlock()
        }
    }

    private suspend fun settleEarlier(
        accountId: String,
        key: UUID,
        attempt: Attempt,
        fingerprint: String,
        onCreated: suspend (String) -> Unit,
    ): EarlierOrder {
        val now = clock()
        val found = if (attempt.isTooOld(now)) LookupResult.Unknown else lookup.lookup(key, accountId)
        val order = (found as? LookupResult.Created)?.order
        val sameBag = attempt.possibleCreators() == setOf(fingerprint)
        return when {
            order?.life == OrderLife.Open && sameBag -> {
                consumeAndForget(accountId, key, fingerprint, onCreated)
                EarlierOrder.Arrived(order)
            }

            order?.life == OrderLife.Closed -> {
                EarlierOrder.None
            }

            found == LookupResult.NotFound && !attempt.maybeInFlight(now) -> {
                EarlierOrder.None
            }

            else -> {
                EarlierOrder.Unknown
            }
        }
    }

    /** Pasada la retención, la consulta ya no prueba nada. */
    private fun Attempt.isTooOld(now: Long): Boolean = sentAtEpochMs != null && now - sentAtEpochMs > retentionLimitMs

    /** Su respuesta no llegó y el servidor aún puede estar creando el pedido: que no haya fila no prueba nada. */
    private fun Attempt.maybeInFlight(now: Long): Boolean =
        !lastResponseDefinitive && sentAtEpochMs != null && now - sentAtEpochMs < flightWindowMs

    /**
     * La persona revisó «Mis pedidos» y confirmó que puede seguir: olvida el intento de [accountId] y, si el archivo se
     * había perdido, deja a esa cuenta enviar con una clave nueva. Solo la UI lo llama, nunca automáticamente.
     */
    suspend fun acknowledgeReconciled(accountId: String) {
        accountLocks.getOrPut(accountId) { Mutex() }.withLock {
            update {
                val acknowledged = if (it.lost) it.acknowledged + accountId else it.acknowledged
                it.copy(attempts = it.attempts - accountId, acknowledged = acknowledged)
            }
        }
    }

    /**
     * La cuenta [accountId] se borró en el servidor: su intento ya no se puede consultar ni reenviar. Quita su entrada
     * y su confirmación, sin tocar las de otras cuentas. Espera a un `place` de esa cuenta que siga en curso.
     */
    suspend fun forgetAccount(accountId: String) {
        accountLocks.getOrPut(accountId) { Mutex() }.withLock {
            update { it.copy(attempts = it.attempts - accountId, acknowledged = it.acknowledged - accountId) }
        }
    }

    private sealed interface Gate {
        data class Send(
            val key: UUID,
            /** [Attempt.earlierFingerprints] del intento que se envía. */
            val earlier: Set<String>,
        ) : Gate

        data class Stop(
            val result: PlaceResult<Nothing>,
        ) : Gate
    }

    private suspend fun prepare(
        accountId: String,
        cart: Cart,
        onCreated: suspend (String) -> Unit,
    ): Gate {
        val ledger = store.read()
        val existing = ledger.attempts[accountId]
        val key = existing?.key?.toUuidOrNull()
        return when {
            !ledger.lost && ledger.hasInvalidKey() -> {
                update { it.markLostIfInvalid() }
                Gate.Stop(PlaceResult.NeedsReconciliation)
            }

            ledger.lost && accountId !in ledger.acknowledged -> {
                Gate.Stop(PlaceResult.NeedsReconciliation)
            }

            existing == null -> {
                authorize(accountId, expectedKey = null, cart = cart)
            }

            key == null -> {
                Gate.Stop(PlaceResult.NeedsReconciliation)
            }

            else -> {
                reconcile(accountId, key, existing, cart, onCreated)
            }
        }
    }

    /**
     * El único paso que deja pasar a un envío, y atómico: sobre el estado VIGENTE (no sobre la lectura de `prepare`)
     * comprueba la barrera `lost`, que la entrada de la cuenta siga siendo la esperada (`null` en un primer envío, o la
     * clave que se reconcilió) y persiste [AttemptPhase.InFlight]. Si algo no cuadra, no hay envío.
     *
     * Con [renewKey] el pedido de [expectedKey] existe y ya se cerró: la misma escritura olvida ese intento y estrena
     * clave, así que si el proceso muere aquí no queda nada del viejo ni un hueco sin registro.
     */
    private suspend fun authorize(
        accountId: String,
        expectedKey: UUID?,
        cart: Cart,
        renewKey: Boolean = false,
    ): Gate =
        storeMutex.withLock {
            val read = store.read()
            val current = read.markLostIfInvalid()
            if (current !== read) store.write(current)
            val blocked = current.lost && accountId !in current.acknowledged
            if (blocked || current.attempts[accountId]?.key != expectedKey?.toString()) {
                Gate.Stop(PlaceResult.NeedsReconciliation)
            } else {
                val previous = current.attempts[accountId].takeUnless { renewKey }
                val key = expectedKey?.takeUnless { renewKey } ?: newKey()
                val earlier = previous?.possibleCreators().orEmpty()
                val attempt =
                    Attempt(key.toString(), cart.fingerprint(), AttemptPhase.InFlight, clock(), false, earlier)
                store.write(current.copy(attempts = current.attempts + (accountId to attempt)))
                Gate.Send(key, earlier)
            }
        }

    private suspend fun reconcile(
        accountId: String,
        key: UUID,
        existing: Attempt,
        cart: Cart,
        onCreated: suspend (String) -> Unit,
    ): Gate {
        val now = clock()
        if (existing.isTooOld(now)) return Gate.Stop(PlaceResult.NeedsReconciliation)
        return when (val found = lookup.lookup(key, accountId)) {
            is LookupResult.Created -> {
                if (found.order.life == OrderLife.Closed) {
                    authorize(accountId, key, cart, renewKey = true)
                } else {
                    val creators = existing.possibleCreators().ifEmpty { setOf(existing.cartFingerprint) }
                    Gate.Stop(openIfSameBag(accountId, key, found.order, creators, cart.fingerprint(), onCreated))
                }
            }

            LookupResult.Unknown -> {
                Gate.Stop(PlaceResult.NeedsReconciliation)
            }

            LookupResult.NotFound -> {
                if (existing.maybeInFlight(
                        now,
                    )
                ) {
                    Gate.Stop(PlaceResult.StillProcessing)
                } else {
                    authorize(accountId, key, cart)
                }
            }
        }
    }

    /**
     * El pedido de [key] existe. Se abre y vacía la bolsa solo si sigue en curso y consta que lo creó la bolsa de ahora:
     * todos los envíos que pudieron crearlo ([creators]) eran de ella. Si no, la bolsa se queda, no se envía nada y la
     * persona lo ve en «Mis pedidos» antes de decidir.
     */
    private suspend fun openIfSameBag(
        accountId: String,
        key: UUID,
        order: AttemptOrder,
        creators: Set<String>,
        fingerprint: String,
        onCreated: suspend (String) -> Unit,
    ): PlaceResult<Nothing> {
        if (order.life != OrderLife.Open) return PlaceResult.NeedsReconciliation
        if (creators != setOf(fingerprint)) return PlaceResult.EarlierOrderArrived
        consumeAndForget(accountId, key, fingerprint, onCreated)
        return PlaceResult.AlreadyCreated(order)
    }

    private suspend fun <T> settle(
        accountId: String,
        sent: Gate.Send,
        result: ApiResult<T>,
        fingerprint: String,
        onCreated: suspend (String) -> Unit,
    ): PlaceResult<T> {
        val key = sent.key
        if (result is ApiResult.Success) {
            consumeAndForget(accountId, key, fingerprint, onCreated)
            return PlaceResult.Created(result.data)
        }
        val error = (result as ApiResult.Failure).error
        return when (result.toAttemptOutcome()) {
            AttemptOutcome.Rejected -> {
                markUncertain(accountId, key, definitive = true, mayHaveCreated = result.afterResend)
                PlaceResult.Failed(error)
            }

            AttemptOutcome.KeyConflict -> {
                settleConflict(accountId, sent, error, fingerprint, onCreated)
            }

            AttemptOutcome.Unknown, AttemptOutcome.Created -> {
                markUncertain(accountId, key, definitive = false)
                PlaceResult.Failed(error)
            }
        }
    }

    // `idempotency_conflict`: la fila existe, así que casi seguro la consulta devuelve `created`. Quien creó el pedido fue
    // un envío anterior con la misma clave, no este: si alguno era de otra bolsa, la de ahora no se vacía (A-2). Mientras
    // la bolsa se quede, el intento también, y el siguiente `place` vuelve a mirar cómo está ese pedido.
    private suspend fun settleConflict(
        accountId: String,
        sent: Gate.Send,
        error: AppError,
        fingerprint: String,
        onCreated: suspend (String) -> Unit,
    ): PlaceResult<Nothing> {
        val key = sent.key
        val found = lookup.lookup(key, accountId)
        markUncertain(accountId, key, definitive = true)
        return when (found) {
            is LookupResult.Created -> {
                val creators = sent.earlier.ifEmpty { setOf(fingerprint) }
                openIfSameBag(accountId, key, found.order, creators, fingerprint, onCreated)
            }

            LookupResult.NotFound -> {
                PlaceResult.Failed(error)
            }

            LookupResult.Unknown -> {
                PlaceResult.NeedsReconciliation
            }
        }
    }

    // Solo si la clave guardada sigue siendo la que se envió: una respuesta atrasada no cierra otro intento. Con
    // [mayHaveCreated] el rechazo es de un reenvío automático y una copia anterior de este mismo envío pudo seguir en curso:
    // no se espera (la clave es la misma, así que no se duplica nada), pero su bolsa queda entre las que pudieron crearlo.
    private suspend fun markUncertain(
        accountId: String,
        key: UUID,
        definitive: Boolean,
        mayHaveCreated: Boolean = false,
    ) = update { ledger ->
        val current = ledger.attempts[accountId]
        if (current?.key != key.toString()) {
            ledger
        } else {
            val earlier = current.earlierFingerprints
            val next =
                current.copy(
                    phase = AttemptPhase.Uncertain,
                    lastResponseDefinitive = definitive,
                    earlierFingerprints = if (mayHaveCreated) earlier + current.cartFingerprint else earlier,
                )
            ledger.copy(attempts = ledger.attempts + (accountId to next))
        }
    }

    // El pedido existe: consumir la bolsa y olvidar el intento no se corta a medias. Si consumir falla, el intento
    // queda guardado y el siguiente `place` lo recupera por la consulta.
    private suspend fun consumeAndForget(
        accountId: String,
        key: UUID,
        fingerprint: String,
        onCreated: suspend (String) -> Unit,
    ) = withContext(NonCancellable) {
        onCreated(fingerprint)
        forget(accountId, key)
    }

    private suspend fun forget(
        accountId: String,
        key: UUID,
    ) = update { ledger ->
        if (ledger.attempts[accountId]?.key ==
            key.toString()
        ) {
            ledger.copy(attempts = ledger.attempts - accountId)
        } else {
            ledger
        }
    }

    private suspend fun update(transform: (Ledger) -> Ledger) {
        storeMutex.withLock { store.write(transform(store.read())) }
    }
}

/**
 * Las bolsas de los envíos hechos hasta ahora con esta clave que pudieron crear el pedido. Un rechazo no crea nada,
 * salvo que llegara tras un reenvío automático: entonces su bolsa ya está en [Attempt.earlierFingerprints].
 */
private fun Attempt.possibleCreators(): Set<String> =
    if (lastResponseDefinitive) earlierFingerprints else earlierFingerprints + cartFingerprint

private fun Ledger.hasInvalidKey() = attempts.values.any { it.key.toUuidOrNull() == null }

/** Una sola clave ilegible en cualquier cuenta es pérdida global: nadie puede enviar hasta confirmar. */
private fun Ledger.markLostIfInvalid() =
    if (!lost &&
        hasInvalidKey()
    ) {
        copy(lost = true, acknowledged = emptySet())
    } else {
        this
    }

private fun String.toUuidOrNull(): UUID? =
    try {
        UUID.fromString(this)
    } catch (_: IllegalArgumentException) {
        null
    }
