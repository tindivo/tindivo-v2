package com.tindivo.customer.feature.orders

import androidx.datastore.core.CorruptionException
import androidx.datastore.core.DataStore
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.Serializer
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.AccountScopedData
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID

/**
 * Una captura que se mandó confirmar sin que conste qué hizo el servidor con ella (C1D-003), en el prepago o en el pago
 * opcional. Solo lo que hace falta para no volver a mandar pagar al reabrir: de quién, de qué pedido y [attempt], el
 * `proofAttempt` que había antes de mandarla (si sube, la recibió y la rechazaron). Ni la imagen ni su ruta.
 */
@Serializable
data class ProofDoubt(
    val accountId: String,
    val orderId: String,
    val attempt: Int,
)

/** Un pedido del que ya consta, después de perderse el registro, que no quedó ninguna captura incierta. */
@Serializable
data class SettledOrder(
    val accountId: String,
    val orderId: String,
)

private const val PROOF_DOUBTS_VERSION = 1

/**
 * El formato en disco de [ProofDoubts]. [lost]: el archivo de antes no se pudo leer y no se sabe qué dudas tenía ni de quién
 * (C1D-005); desde ahí, cualquier pedido que no esté en [settled] pudo tener una. [checks] cuenta las veces que se miró un
 * pedido: cambia en cada una para que DataStore escriba de verdad (no escribe lo que no cambia).
 */
@Serializable
data class ProofDoubtsSnapshot(
    val version: Int = PROOF_DOUBTS_VERSION,
    val doubts: List<ProofDoubt> = emptyList(),
    val lost: Boolean = false,
    val settled: List<SettledOrder> = emptyList(),
    val checks: Long = 0,
)

/** Lo que consta en este celular de las capturas de un pedido. */
sealed interface ProofRecord {
    /** Ninguna quedó incierta. */
    data object Clear : ProofRecord

    data class InDoubt(
        val doubt: ProofDoubt,
    ) : ProofRecord

    /** El registro se perdió y nada aclaró todavía este pedido: no se sabe. */
    data object Lost : ProofRecord
}

/**
 * Las capturas inciertas, en disco (KT-9): sobreviven a cerrar la pantalla y a que el sistema mate la app. Se anotan antes
 * de confirmar y se retiran con lo que diga el servidor. Todo puede lanzar `IOException`: decide quien llama.
 *
 * Si el archivo se perdió, la protección cubre todos los pedidos de todas las cuentas de este celular, porque no se sabe de
 * cuál era la duda, y no caduca con la hora, que se puede cambiar. Se levanta pedido por pedido ([settle], [notPaidYet]):
 * uno que la app ve antes de que el negocio lo acepte sale solo, así que a los pedidos nuevos no se les pregunta nada.
 */
class ProofDoubts(
    private val store: DataStore<ProofDoubtsSnapshot>,
) : AccountScopedData {
    /**
     * Lo que consta de un pedido, mirado con una escritura y no solo leído: si el celular no puede guardar, tampoco podría
     * dejar constancia de la captura que se mande después, y eso hay que saberlo antes de enseñar a quién pagar.
     */
    suspend fun open(
        accountId: String,
        orderId: UUID,
    ): ProofRecord = store.updateData { it.copy(checks = it.checks + 1) }.recordOf(accountId, orderId)

    /**
     * Anota [doubt], en lugar de la que hubiera de ese pedido, y dice si quedó anotada. [stillCurrent] se mira DENTRO de la
     * escritura: si la sesión ya se cerró no anota nada, y así lo que olvida [forgetAccount] al borrar la cuenta no vuelve
     * a aparecer.
     */
    suspend fun remember(
        doubt: ProofDoubt,
        stillCurrent: () -> Boolean,
    ): Boolean =
        store
            .updateData { current ->
                val others = current.without(doubt.accountId, doubt.orderId)
                if (stillCurrent()) others.copy(doubts = others.doubts + doubt) else current
            }.doubts
            .contains(doubt)

    /** El servidor contestó que no a la captura recién anotada: no quedó ninguna duda nueva, y de lo anterior no dice nada. */
    suspend fun withdraw(
        accountId: String,
        orderId: UUID,
    ) {
        store.updateData { it.copy(doubts = it.doubts.filterNot { doubt -> doubt.isOf(accountId, "$orderId") }) }
    }

    /** El servidor ya dijo en qué quedó el pedido: sin duda y, con el registro perdido, aclarado ([stillCurrent]: ver [remember]). */
    suspend fun settle(
        accountId: String,
        orderId: UUID,
        stillCurrent: () -> Boolean,
    ) {
        store.updateData { it.settling(accountId, "$orderId", stillCurrent) }
    }

    /**
     * La persona dice que todavía no pagó: aclara un pedido del que no se sabía nada. Si consta una captura incierta suya,
     * no la toca: devuelve lo que quedó.
     */
    suspend fun notPaidYet(
        accountId: String,
        orderId: UUID,
        stillCurrent: () -> Boolean,
    ): ProofRecord =
        store
            .updateData { current ->
                val known = current.recordOf(accountId, orderId) is ProofRecord.InDoubt
                if (known) current else current.settling(accountId, "$orderId", stillCurrent)
            }.recordOf(accountId, orderId)

    /** Lo que nombra a esa cuenta. [ProofDoubtsSnapshot.lost] se queda: no es de nadie, y protege a las demás. */
    override suspend fun forgetAccount(accountId: String) {
        store.updateData { current ->
            current.copy(
                doubts = current.doubts.filterNot { it.accountId == accountId },
                settled = current.settled.filterNot { it.accountId == accountId },
            )
        }
    }
}

private fun ProofDoubt.isOf(
    account: String,
    order: String,
) = accountId == account && orderId == order

private fun ProofDoubtsSnapshot.recordOf(
    accountId: String,
    orderId: UUID,
): ProofRecord {
    val doubt = doubts.firstOrNull { it.isOf(accountId, "$orderId") }
    return when {
        doubt != null -> ProofRecord.InDoubt(doubt)
        lost && SettledOrder(accountId, "$orderId") !in settled -> ProofRecord.Lost
        else -> ProofRecord.Clear
    }
}

private fun ProofDoubtsSnapshot.without(
    accountId: String,
    orderId: String,
): ProofDoubtsSnapshot =
    copy(
        doubts = doubts.filterNot { it.isOf(accountId, orderId) },
        settled = settled - SettledOrder(accountId, orderId),
    )

private fun ProofDoubtsSnapshot.settling(
    accountId: String,
    orderId: String,
    stillCurrent: () -> Boolean,
): ProofDoubtsSnapshot {
    val others = without(accountId, orderId)
    // Sin registro perdido no hace falta anotar nada: que no haya duda ya lo dice todo.
    return if (lost &&
        stillCurrent()
    ) {
        others.copy(settled = others.settled + SettledOrder(accountId, orderId))
    } else {
        others
    }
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
