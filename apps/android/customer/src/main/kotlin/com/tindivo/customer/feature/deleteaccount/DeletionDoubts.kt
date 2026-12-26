package com.tindivo.customer.feature.deleteaccount

import com.tindivo.customer.session.AccountAnswer
import com.tindivo.customer.session.AccountQuestion
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.signedInAccount

/**
 * Los borrados pedidos cuya respuesta no se sabe, en memoria (en disco, [DeletionIntents]). No es seguro entre
 * corrutinas: [DeletedAccountCleanup] lo usa con su candado.
 *
 * De cada uno se guarda la pregunta a Auth ([AccountQuestion]) desde que se pide el borrado: si la cuenta sí se borró, la
 * sesión se cierra sola con el siguiente 401, y con ella se iría el único token que puede probarlo.
 */
internal class DeletionDoubts(
    private val sessionStore: SessionStore,
) {
    /** Se pidió con la generación [generation]; [waiting]: se preguntó y Auth no contestó. */
    private class Doubt(
        val generation: Long,
        var question: AccountQuestion?,
        var waiting: Boolean = false,
    )

    private val doubts = mutableMapOf<String, Doubt>()

    fun add(
        accountId: String,
        generation: Long,
    ) {
        doubts[accountId] = Doubt(generation, sessionStore.accountQuestion(accountId))
    }

    fun remove(accountId: String) {
        doubts.remove(accountId)
    }

    operator fun contains(accountId: String): Boolean = accountId in doubts

    fun isEmpty(): Boolean = doubts.isEmpty()

    /**
     * La cuenta en duda que entró DESPUÉS de pedir su borrado: vive (a quien se borró, Auth le da otro identificador). La
     * generación se lee antes que el estado (ver SessionStore.signInGeneration).
     */
    fun enteredSince(): String? {
        val generation = sessionStore.signInGeneration.value
        val entered = sessionStore.signedInAccount() ?: return null
        return entered.takeIf { doubts[it]?.let { doubt -> generation > doubt.generation } == true }
    }

    /** Las preguntas que todavía sirven, con el token vigente si la sesión sigue ahí. */
    fun questions(): Map<String, AccountQuestion> {
        val usable = mutableMapOf<String, AccountQuestion>()
        doubts.forEach { (accountId, doubt) ->
            sessionStore.accountQuestion(accountId)?.let { doubt.question = it }
            if (doubt.question?.expired == true) doubt.question = null
            doubt.question?.let { usable[accountId] = it }
        }
        return usable
    }

    fun answered(
        accountId: String,
        answer: AccountAnswer,
    ) {
        doubts[accountId]?.waiting = answer == AccountAnswer.NoAnswer
    }

    /** Hay una pregunta sin contestar que todavía sirve: el token vence, así que esto no dura. */
    fun waiting(): Boolean = doubts.values.any { it.waiting && it.question?.expired == false }
}
