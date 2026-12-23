package com.tindivo.customer.feature.orders

import androidx.datastore.core.CorruptionException
import androidx.datastore.core.DataStore
import androidx.datastore.core.Serializer
import com.tindivo.customer.feature.AccountScopedData
import kotlinx.coroutines.flow.first
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID

/**
 * Una captura del prepago normal que se mandó confirmar sin que conste qué hizo el servidor con ella (C1D-003). Solo lo
 * que hace falta para no volver a mandar pagar al reabrir: de quién, de qué pedido y [attempt], el `proofAttempt` que
 * había antes de mandarla (si sube, la recibió y la rechazaron). Ni la imagen ni su ruta.
 */
@Serializable
data class ProofDoubt(
    val accountId: String,
    val orderId: String,
    val attempt: Int,
)

private const val PROOF_DOUBTS_VERSION = 1

/** El formato en disco de [ProofDoubts]. */
@Serializable
data class ProofDoubtsSnapshot(
    val version: Int = PROOF_DOUBTS_VERSION,
    val doubts: List<ProofDoubt> = emptyList(),
)

/**
 * Las capturas inciertas, en disco (KT-9): sobreviven a cerrar la pantalla y a que el sistema mate la app. Se anotan antes
 * de confirmar y se retiran con lo que diga el servidor. Todo puede lanzar `IOException`: decide quien llama.
 */
class ProofDoubts(
    private val store: DataStore<ProofDoubtsSnapshot>,
) : AccountScopedData {
    suspend fun find(
        accountId: String,
        orderId: UUID,
    ): ProofDoubt? =
        store.data
            .first()
            .doubts
            .firstOrNull { it.isOf(accountId, orderId) }

    /**
     * Anota [doubt], en lugar de la que hubiera de ese pedido. [stillCurrent] se mira DENTRO de la escritura: si la sesión
     * ya se cerró no anota nada, y así lo que olvida [forgetAccount] al borrar la cuenta no vuelve a aparecer.
     */
    suspend fun remember(
        doubt: ProofDoubt,
        stillCurrent: () -> Boolean,
    ) {
        store.updateData { current ->
            val others = current.doubts.filterNot { it.accountId == doubt.accountId && it.orderId == doubt.orderId }
            if (stillCurrent()) current.copy(doubts = others + doubt) else current
        }
    }

    suspend fun forget(
        accountId: String,
        orderId: UUID,
    ) {
        store.updateData { current -> current.copy(doubts = current.doubts.filterNot { it.isOf(accountId, orderId) }) }
    }

    override suspend fun forgetAccount(accountId: String) {
        store.updateData { current -> current.copy(doubts = current.doubts.filterNot { it.accountId == accountId }) }
    }

    private fun ProofDoubt.isOf(
        account: String,
        order: UUID,
    ) = accountId == account && orderId == order.toString()
}

/** Un archivo ilegible o de otra versión es [CorruptionException]: el manejador lo reemplaza por «ninguna duda». */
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
