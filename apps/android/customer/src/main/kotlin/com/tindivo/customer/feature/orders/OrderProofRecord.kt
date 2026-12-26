package com.tindivo.customer.feature.orders

import androidx.lifecycle.SavedStateHandle
import java.io.IOException
import java.util.UUID

/** La cuenta que quiso mandar una captura sin poder anotarla: a otra no se le aplica. */
private const val UNSAVED_PROOF = "unsavedProof"

/**
 * El registro de capturas inciertas ([ProofDoubts]) visto desde la pantalla de un pedido. Nunca lanza: `null` es que el
 * celular no lo pudo leer o escribir.
 *
 * Una captura que no se pudo anotar queda marcada en el estado de la pantalla ([saved]), que sobrevive a girar y a que el
 * sistema mate la app, hasta que el disco vuelva y la marca pase allí ([open]). Quitar la app de recientes borra ese estado.
 */
internal class OrderProofRecord(
    private val doubts: ProofDoubts,
    private val saved: SavedStateHandle,
) {
    /** Ver [ProofDoubts.open]. Con la marca puesta, de paso la guarda en disco. */
    suspend fun open(
        account: String,
        orderId: UUID,
        stillCurrent: () -> Boolean,
    ): ProofRecord? {
        val unsaved = saved.get<String>(UNSAVED_PROOF) == account
        var written = false
        val record =
            orNull { doubts.open(account, orderId, unsaved) { stillCurrent().also { current -> written = current } } }
        if (unsaved && written && record != null) unmark()
        return record
    }

    /** Ver [ProofDoubts.look]. */
    suspend fun look(
        account: String,
        orderId: UUID,
        stillCurrent: () -> Boolean,
    ): ProofRecord? = orNull { doubts.look(account, orderId, stillCurrent) }

    /** Ver [ProofDoubts.remember]. `false`: no quedó constancia en disco, así que no se puede confirmar. */
    suspend fun remember(
        doubt: ProofDoubt,
        stillCurrent: () -> Boolean,
    ): Boolean {
        val noted = orNull { doubts.remember(doubt, stillCurrent) }
        if (noted == null) saved[UNSAVED_PROOF] = doubt.accountId
        if (noted == true) unmark()
        return noted == true
    }

    /** Ver [ProofDoubts.withdraw]. */
    suspend fun withdraw(doubt: ProofDoubt): ProofRecord? = orNull { doubts.withdraw(doubt) }

    /** Ver [ProofDoubts.notPaidYet]. */
    suspend fun notPaidYet(
        account: String,
        orderId: UUID,
        stillCurrent: () -> Boolean,
    ): ProofRecord? = orNull { doubts.notPaidYet(account, orderId, stillCurrent) }?.also { unmark() }

    /** Ver [ProofDoubts.settle]. Si falla, al reabrir lo resuelve el mismo servidor. */
    suspend fun settle(
        account: String,
        orderId: UUID,
        seen: Int,
        stillCurrent: () -> Boolean,
    ) {
        orNull { doubts.settle(account, orderId, seen, stillCurrent) }
    }

    /** El servidor aclaró el pedido: la captura sin anotar ya no importa. */
    fun unmark() {
        saved.remove<String>(UNSAVED_PROOF)
    }

    private inline fun <T> orNull(block: () -> T): T? =
        try {
            block()
        } catch (ignored: IOException) {
            null
        }
}
