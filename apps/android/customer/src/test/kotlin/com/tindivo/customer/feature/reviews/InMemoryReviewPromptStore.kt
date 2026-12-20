package com.tindivo.customer.feature.reviews

import com.tindivo.customer.support.ReviewPromptStore
import java.time.Instant

/** El almacén de la marca en memoria, para las pruebas; cuenta cuántas veces se anotó. */
internal class InMemoryReviewPromptStore(
    private var accountId: String? = null,
    private var deliveredAt: Instant? = null,
) : ReviewPromptStore {
    var marks = 0
        private set

    override suspend fun lastAnswered(accountId: String): Instant? =
        if (this.accountId ==
            accountId
        ) {
            deliveredAt
        } else {
            null
        }

    override suspend fun markAnswered(
        accountId: String,
        deliveredAt: Instant,
    ) {
        marks++
        val previous = if (this.accountId == accountId) this.deliveredAt else null
        this.accountId = accountId
        this.deliveredAt = if (previous != null && previous.isAfter(deliveredAt)) previous else deliveredAt
    }

    override suspend fun forgetAccount(accountId: String) {
        if (this.accountId == accountId) {
            this.accountId = null
            deliveredAt = null
        }
    }
}
