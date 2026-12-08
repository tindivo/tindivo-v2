package com.tindivo.customer.di

import android.content.Context
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.reviews.DataStoreReviewPromptStore
import com.tindivo.customer.feature.reviews.ReviewPromptSerializer
import com.tindivo.customer.feature.reviews.ReviewPromptSnapshot
import com.tindivo.customer.feature.reviews.ReviewPromptStore
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import java.io.File
import javax.inject.Singleton

private const val REVIEW_PROMPT_FILE = "tindivo_review_prompt.json"

@Module
@InstallIn(SingletonComponent::class)
internal object ReviewModule {
    /** En `noBackupFilesDir`, como las preferencias de avisos: lo respondido es de este aparato. Ilegible = sin marca. */
    @Provides
    @Singleton
    fun provideReviewPromptStore(
        @ApplicationContext context: Context,
        @IoDispatcher io: CoroutineDispatcher,
    ): ReviewPromptStore =
        DataStoreReviewPromptStore(
            DataStoreFactory.create(
                serializer = ReviewPromptSerializer,
                corruptionHandler =
                    ReplaceFileCorruptionHandler<ReviewPromptSnapshot>(produceNewData = { ReviewPromptSnapshot() }),
                scope = CoroutineScope(io + SupervisorJob()),
                produceFile = { File(context.noBackupFilesDir, REVIEW_PROMPT_FILE) },
            ),
        )
}
