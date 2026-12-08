package com.tindivo.customer.support

import java.time.Instant

/**
 * La entrega del último pedido por el que la persona ya respondió algo (descartó, cerró o envió), EN ESTE APARATO. La
 * pregunta emergente solo sale por un pedido entregado DESPUÉS de esa marca: los más viejos que el servidor siga
 * ofreciendo no saltan solos.
 */
interface ReviewPromptStore {
    /** La marca de [accountId], o `null` si no hay o es de otra cuenta. */
    suspend fun lastAnswered(accountId: String): Instant?

    /** Anota que ya se respondió por un pedido entregado en [deliveredAt]. Nunca retrocede la marca de esa cuenta. */
    suspend fun markAnswered(
        accountId: String,
        deliveredAt: Instant,
    )

    /** La cuenta se borró: su marca no se queda. */
    suspend fun forgetAccount(accountId: String)
}
