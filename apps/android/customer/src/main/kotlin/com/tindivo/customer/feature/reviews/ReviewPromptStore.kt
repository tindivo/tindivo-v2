package com.tindivo.customer.feature.reviews

import androidx.datastore.core.CorruptionException
import androidx.datastore.core.DataStore
import androidx.datastore.core.Serializer
import com.tindivo.customer.support.ReviewPromptStore
import kotlinx.coroutines.flow.first
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.InputStream
import java.io.OutputStream
import java.time.Instant
import java.time.format.DateTimeParseException

internal const val REVIEW_PROMPT_STORE_VERSION = 1

@Serializable
internal data class ReviewPromptSnapshot(
    val version: Int = REVIEW_PROMPT_STORE_VERSION,
    val accountId: String? = null,
    val deliveredAt: String? = null,
)

internal class DataStoreReviewPromptStore(
    private val store: DataStore<ReviewPromptSnapshot>,
) : ReviewPromptStore {
    override suspend fun lastAnswered(accountId: String): Instant? {
        val snapshot = store.data.first()
        if (snapshot.accountId != accountId) return null
        return snapshot.deliveredAt?.let { parseInstantOrNull(it) }
    }

    override suspend fun markAnswered(
        accountId: String,
        deliveredAt: Instant,
    ) {
        store.updateData { snapshot ->
            val previous =
                if (snapshot.accountId ==
                    accountId
                ) {
                    snapshot.deliveredAt?.let { parseInstantOrNull(it) }
                } else {
                    null
                }
            val latest = if (previous != null && previous.isAfter(deliveredAt)) previous else deliveredAt
            snapshot.copy(accountId = accountId, deliveredAt = latest.toString())
        }
    }

    override suspend fun forgetAccount(accountId: String) {
        store.updateData { snapshot ->
            if (snapshot.accountId == accountId) ReviewPromptSnapshot() else snapshot
        }
    }
}

private fun parseInstantOrNull(text: String): Instant? =
    try {
        Instant.parse(text)
    } catch (_: DateTimeParseException) {
        null
    }

/** Un archivo ilegible o de otra versión es corrupción: el módulo lo reemplaza por «sin marca». */
internal object ReviewPromptSerializer : Serializer<ReviewPromptSnapshot> {
    private val json =
        Json {
            ignoreUnknownKeys = false
            encodeDefaults = true
        }

    override val defaultValue: ReviewPromptSnapshot = ReviewPromptSnapshot()

    override suspend fun readFrom(input: InputStream): ReviewPromptSnapshot {
        val snapshot =
            try {
                json.decodeFromString(ReviewPromptSnapshot.serializer(), input.readBytes().decodeToString())
            } catch (e: IllegalArgumentException) {
                throw CorruptionException("La marca de la pregunta de reseña no se pudo leer", e)
            }
        if (snapshot.version != REVIEW_PROMPT_STORE_VERSION) {
            throw CorruptionException("Versión ${snapshot.version} desconocida")
        }
        return snapshot
    }

    override suspend fun writeTo(
        t: ReviewPromptSnapshot,
        output: OutputStream,
    ) {
        output.write(json.encodeToString(ReviewPromptSnapshot.serializer(), t).encodeToByteArray())
    }
}
