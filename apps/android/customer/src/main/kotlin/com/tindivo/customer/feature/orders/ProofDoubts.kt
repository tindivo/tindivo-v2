package com.tindivo.customer.feature.orders

import androidx.datastore.core.CorruptionException
import androidx.datastore.core.DataStore
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.Serializer
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.AccountScopedData
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Una captura que se mandó confirmar sin que conste qué hizo el servidor con ella (C1D-003), en el prepago o en el pago
 * opcional. Solo lo que hace falta para no volver a mandar pagar al reabrir: de quién, de qué pedido y [attempt], el
 * `proofAttempt` que había antes de mandarla. Ni la imagen ni su ruta: de la ruta, solo [print], su huella, para reconocerla si el
 * servidor la nombra. `null`: anotada antes de guardar huellas.
 */
@Serializable
data class ProofDoubt(
    val accountId: String,
    val orderId: String,
    val attempt: Int,
    val print: String? = null,
)

/** Lo que el servidor tiene de un pedido: cuántas capturas recibió, y la huella de la última, la hayan rechazado o no. */
data class ServerProof(
    val attempts: Int,
    val print: String?,
)

/** Un pedido del que ya consta, después de perderse el registro, que no quedó ninguna captura incierta. */
@Serializable
data class SettledOrder(
    val accountId: String,
    val orderId: String,
)

/**
 * Un pedido del que se quiso mandar una captura y no consta que llegara: quien tocó enviar quizá ya transfirió. [attempt], como
 * en [ProofDoubt]: los intentos que había. Una captura que no llega no gasta ninguno.
 */
@Serializable
data class UnsavedOrder(
    val accountId: String,
    val orderId: String,
    val attempt: Int = 0,
)

private const val PROOF_DOUBTS_VERSION = 1

/** El pedido entero quedó aclarado, sea cual sea el intento ([ProofDoubts.settle]). */
internal const val ALL_ATTEMPTS = Int.MAX_VALUE

/**
 * El formato en disco de [ProofDoubts]. [lost]: el archivo de antes no se pudo leer y no se sabe qué dudas tenía ni de quién
 * (C1D-005); desde ahí, cualquier pedido que no esté en [settled] pudo tener una. Un pedido puede tener varias [doubts]: una
 * por cada captura sin respuesta. [checks] cuenta las veces que se miró un pedido: cambia en cada una para que DataStore
 * escriba de verdad (no escribe lo que no cambia).
 */
@Serializable
data class ProofDoubtsSnapshot(
    val version: Int = PROOF_DOUBTS_VERSION,
    val doubts: List<ProofDoubt> = emptyList(),
    val lost: Boolean = false,
    val settled: List<SettledOrder> = emptyList(),
    val checks: Long = 0,
    val unsaved: List<UnsavedOrder> = emptyList(),
)

/** Lo que consta en este celular de las capturas de un pedido. */
sealed interface ProofRecord {
    /** Ninguna quedó incierta. */
    data object Clear : ProofRecord

    /** [doubt] es la del intento más alto: aclarada esa, lo están todas. */
    data class InDoubt(
        val doubt: ProofDoubt,
    ) : ProofRecord

    /** Se quiso mandar una captura y no consta que llegara ([UnsavedOrder]): que rechacen otra no dice nada de esta. */
    data object Tried : ProofRecord

    /** El registro se perdió y nada lo aclaró todavía. */
    data object Lost : ProofRecord
}

/**
 * Las capturas inciertas, en disco (KT-9): sobreviven a cerrar la pantalla y a que el sistema mate la app. Que se quiso mandar
 * una se anota antes de la primera petición ([markTried]); que pudo llegar, antes de confirmar ([remember]). Las retira lo que
 * diga el servidor. Todo puede lanzar `IOException`: decide quien llama.
 *
 * Si el archivo se perdió, la protección cubre todos los pedidos de todas las cuentas de este celular, porque no se sabe de
 * cuál era la duda, y no caduca con la hora, que se puede cambiar. Se levanta pedido por pedido ([settle], [notPaidYet]):
 * uno que la app ve antes de que el negocio lo acepte sale solo, así que a los pedidos nuevos no se les pregunta nada.
 */
class ProofDoubts(
    private val store: DataStore<ProofDoubtsSnapshot>,
) : AccountScopedData {
    /**
     * Los pedidos con una captura que [markTried] o [remember] no pudieron anotar, mientras viva la app: valen para cualquier
     * pantalla del pedido, y pasan al disco en cuanto vuelva a escribir ([open]).
     */
    private val pendingUnsaved: MutableSet<UnsavedOrder> = ConcurrentHashMap.newKeySet()

    /**
     * Lo que consta de un pedido, mirado con una escritura y no solo leído: si el celular no puede guardar, tampoco podría
     * dejar constancia de la captura que se mande después, y eso hay que saberlo antes de enseñar a quién pagar. Con
     * [unsaved] (los intentos que había), o si no se pudo anotar antes, anota de paso que se quiso mandar una captura
     * ([stillCurrent]: ver [remember]).
     */
    suspend fun open(
        accountId: String,
        orderId: UUID,
        unsaved: Int? = null,
        stillCurrent: () -> Boolean = { true },
    ): ProofRecord {
        val pending = pendingUnsaved.filterTo(mutableSetOf()) { it.isOf(accountId, "$orderId") }
        if (unsaved != null) pending += UnsavedOrder(accountId, "$orderId", unsaved)
        var saved = false
        val record =
            store
                .updateData { current ->
                    saved = pending.isNotEmpty() && stillCurrent()
                    val marks = if (saved) (current.unsaved + pending).distinct() else current.unsaved
                    current.copy(checks = current.checks + 1, unsaved = marks)
                }.recordOf(accountId, "$orderId")
        // Con la sesión cerrada a mitad no se escribió: la marca sigue en memoria para cuando la cuenta vuelva a entrar.
        if (saved) pendingUnsaved -= pending
        return record
    }

    /**
     * Lo que consta, por si otra pantalla del mismo pedido anotó algo, o no pudo, desde [open]. No cambia nada, así que no
     * escribe; va en la fila de las escrituras para ver las que se pidieron antes.
     */
    suspend fun look(
        accountId: String,
        orderId: UUID,
        stillCurrent: () -> Boolean,
    ): ProofRecord {
        val pending = pendingUnsaved.any { it.isOf(accountId, "$orderId") }
        if (pending) return open(accountId, orderId, stillCurrent = stillCurrent)
        return store.updateData { it }.recordOf(accountId, "$orderId")
    }

    /** Lo que consta de un pedido cada vez que cambia, lo cambie la pantalla que lo cambie. */
    fun changes(
        accountId: String,
        orderId: UUID,
    ): Flow<ProofRecord> = store.data.map { it.recordOf(accountId, "$orderId") }.distinctUntilChanged()

    /**
     * Se va a mandar una captura: se anota antes de la primera petición. Devuelve lo que consta del pedido; `null`: no quedó
     * anotado ([stillCurrent]: ver [remember]). No lo quita ningún fallo ni un «no» del servidor, tampoco que rechacen una
     * captura: solo que llegue una posterior de este celular ([remember]), [settle] o [notPaidYet].
     */
    suspend fun markTried(
        order: UnsavedOrder,
        stillCurrent: () -> Boolean,
    ): ProofRecord? {
        var noted = false
        val record =
            try {
                store
                    .updateData { current ->
                        noted = stillCurrent()
                        val isNew = noted && order !in current.unsaved
                        if (isNew) current.copy(unsaved = current.unsaved + order) else current
                    }.recordOf(order.accountId, order.orderId)
            } catch (e: IOException) {
                pendingUnsaved += order
                throw e
            }
        if (!noted) return null
        pendingUnsaved -= order
        return record
    }

    /**
     * Anota [doubt] sin quitar las que hubiera de ese pedido, y dice si quedó anotada. Ocupa el lugar de las que no llegaron
     * ([markTried]): desde aquí importa la última que se mandó. [stillCurrent] se mira DENTRO de la
     * escritura: si la sesión ya se cerró no anota nada, y así lo que olvida [forgetAccount] al borrar la cuenta no vuelve
     * a aparecer.
     */
    suspend fun remember(
        doubt: ProofDoubt,
        stillCurrent: () -> Boolean,
    ): Boolean {
        val order = UnsavedOrder(doubt.accountId, doubt.orderId, doubt.attempt)
        var noted = false
        try {
            store.updateData { current ->
                noted = stillCurrent()
                if (noted) current.remembering(doubt) else current
            }
        } catch (e: IOException) {
            pendingUnsaved += order
            throw e
        }
        if (noted) pendingUnsaved.removeAll { it.isOf(doubt.accountId, doubt.orderId) }
        return noted
    }

    /**
     * La captura recién anotada con [doubt] no salió, o el servidor contestó que no: se retira solo esa, porque de las demás (de
     * antes, o de otra pantalla) no se sabe nada, y queda como una que no llegó. Si era el reenvío de una que ya estaba en duda,
     * esa sigue igual. Devuelve lo que queda.
     */
    suspend fun withdraw(doubt: ProofDoubt): ProofRecord =
        store
            .updateData { current ->
                val left = current.doubts - doubt
                val tried = UnsavedOrder(doubt.accountId, doubt.orderId, doubt.attempt)
                // Si la duda ya no está, la cuenta se borró: no se vuelve a escribir nada suyo.
                val isNew = doubt in current.doubts && doubt !in left && tried !in current.unsaved
                current.copy(doubts = left, unsaved = if (isNew) current.unsaved + tried else current.unsaved)
            }.recordOf(doubt.accountId, doubt.orderId)

    /**
     * Lo que queda por aclarar de un pedido con lo que el servidor tiene de él ([proof]), que puede ser de otro aparato. Una
     * captura en duda se retira solo si es la que él nombra, y con ella las que se mandaron antes. Si su intento lo gastó otra, ya
     * no puede llegar: queda como una que no llegó. Los intentos solo suben, así que una respuesta atrasada tampoco engaña.
     */
    suspend fun answer(
        accountId: String,
        orderId: UUID,
        proof: ServerProof,
    ): ProofRecord = store.updateData { it.answering(accountId, "$orderId", proof) }.recordOf(accountId, "$orderId")

    /**
     * El servidor recibió la captura de este celular, que es el intento [seen], o ya no queda nada que pagar ([ALL_ATTEMPTS]): se
     * retira lo anotado hasta ahí (la captura que se manda con [ProofDoubt.attempt] intentos hechos es el siguiente) y, con el
     * registro perdido, el pedido queda aclarado ([stillCurrent]: ver [remember]). La de un intento posterior se queda.
     */
    suspend fun settle(
        accountId: String,
        orderId: UUID,
        seen: Int = ALL_ATTEMPTS,
        stillCurrent: () -> Boolean,
    ) {
        pendingUnsaved.removeAll { it.isOf(accountId, "$orderId") && it.attempt < seen }
        store.updateData { it.settling(accountId, "$orderId", seen, stillCurrent) }
    }

    /**
     * La persona dice que todavía no pagó: aclara un pedido del que no se sabía nada. Si consta una captura incierta suya,
     * no la toca: devuelve lo que quedó. Escribe siempre, como [open]: si el celular no puede guardar, lanza.
     */
    suspend fun notPaidYet(
        accountId: String,
        orderId: UUID,
        stillCurrent: () -> Boolean,
    ): ProofRecord {
        val left =
            store
                .updateData { current ->
                    val known = current.recordOf(accountId, "$orderId") is ProofRecord.InDoubt
                    val next =
                        if (known) current else current.settling(accountId, "$orderId", ALL_ATTEMPTS, stillCurrent)
                    next.copy(checks = current.checks + 1)
                }.recordOf(accountId, "$orderId")
        pendingUnsaved.removeAll { it.isOf(accountId, "$orderId") }
        return left
    }

    /** Lo que nombra a esa cuenta. [ProofDoubtsSnapshot.lost] se queda: no es de nadie, y protege a las demás. */
    override suspend fun forgetAccount(accountId: String) {
        pendingUnsaved.removeAll { it.accountId == accountId }
        store.updateData { current ->
            current.copy(
                doubts = current.doubts.filterNot { it.accountId == accountId },
                settled = current.settled.filterNot { it.accountId == accountId },
                unsaved = current.unsaved.filterNot { it.accountId == accountId },
            )
        }
    }
}

private fun ProofDoubt.isOf(
    account: String,
    order: String,
) = accountId == account && orderId == order

private fun UnsavedOrder.isOf(
    account: String,
    order: String,
) = accountId == account && orderId == order

private fun ProofDoubtsSnapshot.recordOf(
    accountId: String,
    orderId: String,
): ProofRecord {
    val doubt = doubts.filter { it.isOf(accountId, orderId) }.maxByOrNull { it.attempt }
    val isLost = lost && SettledOrder(accountId, orderId) !in settled
    return when {
        doubt != null -> ProofRecord.InDoubt(doubt)
        unsaved.any { it.isOf(accountId, orderId) } -> ProofRecord.Tried
        isLost -> ProofRecord.Lost
        else -> ProofRecord.Clear
    }
}

private fun ProofDoubtsSnapshot.remembering(doubt: ProofDoubt): ProofDoubtsSnapshot =
    copy(
        doubts = doubts + doubt,
        unsaved = unsaved.filterNot { it.isOf(doubt.accountId, doubt.orderId) },
    )

/** Ver [ProofDoubts.answer]. */
private fun ProofDoubtsSnapshot.answering(
    accountId: String,
    orderId: String,
    proof: ServerProof,
): ProofDoubtsSnapshot {
    val reached = doubts.filter { it.isOf(accountId, orderId) && it.attempt < proof.attempts }
    if (reached.isEmpty()) return this
    val known = reached.indexOfLast { it.print != null && it.print == proof.print }
    val lost = reached.drop(known + 1).map { UnsavedOrder(accountId, orderId, it.attempt) }
    return copy(doubts = doubts - reached.toSet(), unsaved = (unsaved + lost).distinct())
}

private fun ProofDoubtsSnapshot.settling(
    accountId: String,
    orderId: String,
    seen: Int,
    stillCurrent: () -> Boolean,
): ProofDoubtsSnapshot {
    val order = SettledOrder(accountId, orderId)
    return copy(
        doubts = doubts.filterNot { it.isOf(accountId, orderId) && it.attempt < seen },
        unsaved = unsaved.filterNot { it.isOf(accountId, orderId) && it.attempt < seen },
        // Sin registro perdido no hace falta anotar nada: que no haya duda ya lo dice todo.
        settled = if (lost && stillCurrent() && order !in settled) settled + order else settled,
    )
}

/**
 * El DataStore de [ProofDoubts], con lo que se hace ante un archivo ilegible o de otra versión: queda como perdido, nunca
 * como «ninguna duda» (C1D-005). Si ni eso se puede escribir, DataStore lanza `IOException`.
 */
fun proofDoubtsStore(
    scope: CoroutineScope,
    produceFile: () -> File,
): DataStore<ProofDoubtsSnapshot> =
    DataStoreFactory.create(
        serializer = ProofDoubtsSerializer,
        corruptionHandler = ReplaceFileCorruptionHandler { ProofDoubtsSnapshot(lost = true) },
        scope = scope,
        produceFile = produceFile,
    )

/** Un archivo ilegible o de otra versión es [CorruptionException]: ver [proofDoubtsStore]. */
object ProofDoubtsSerializer : Serializer<ProofDoubtsSnapshot> {
    private val json =
        Json {
            ignoreUnknownKeys = false
            encodeDefaults = true
        }

    override val defaultValue: ProofDoubtsSnapshot = ProofDoubtsSnapshot()

    override suspend fun readFrom(input: InputStream): ProofDoubtsSnapshot {
        val snapshot =
            try {
                json.decodeFromString(ProofDoubtsSnapshot.serializer(), input.readBytes().decodeToString())
            } catch (e: IllegalArgumentException) {
                // SerializationException hereda de IllegalArgumentException.
                throw CorruptionException("El registro de capturas inciertas no se pudo leer", e)
            }
        if (snapshot.version != PROOF_DOUBTS_VERSION) {
            throw CorruptionException("Versión ${snapshot.version} desconocida")
        }
        return snapshot
    }

    override suspend fun writeTo(
        t: ProofDoubtsSnapshot,
        output: OutputStream,
    ) {
        output.write(json.encodeToString(ProofDoubtsSnapshot.serializer(), t).encodeToByteArray())
    }
}
