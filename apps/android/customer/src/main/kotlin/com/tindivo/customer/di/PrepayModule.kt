package com.tindivo.customer.di

import android.content.Context
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.core.network.GeneratedJson
import com.tindivo.core.network.PrepayRepository
import com.tindivo.core.network.ProofUploader
import com.tindivo.core.network.createStorageUploadClient
import com.tindivo.customer.BuildConfig
import com.tindivo.customer.feature.AccountScopedData
import com.tindivo.customer.feature.orders.AndroidProofImageEncoder
import com.tindivo.customer.feature.orders.ApiPrepayGateway
import com.tindivo.customer.feature.orders.PrepayGateway
import com.tindivo.customer.feature.orders.ProofDoubts
import com.tindivo.customer.feature.orders.ProofDoubtsSerializer
import com.tindivo.customer.feature.orders.ProofDoubtsSnapshot
import com.tindivo.customer.feature.orders.ProofImageEncoder
import com.tindivo.customer.feature.orders.StorageOrigin
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import java.io.File
import javax.inject.Singleton

private const val PROOF_DOUBTS_FILE = "tindivo_proof_doubts.json"

/** El comprobante de prepago: la API va por el cliente de la app; la subida a Storage, por uno propio y desnudo. */
@Module
@InstallIn(SingletonComponent::class)
internal object PrepayModule {
    @Provides
    @Singleton
    fun providePrepayRepository(
        client: OkHttpClient,
        @IoDispatcher io: CoroutineDispatcher,
    ): PrepayRepository {
        GeneratedJson.ensureConfigured()
        return PrepayRepository(BuildConfig.API_BASE_URL, client, io)
    }

    /** NUNCA el `OkHttpClient` de la app: ese pone el token y las cabeceras `X-Tindivo-*` (ver [ProofUploader]). */
    @Provides
    @Singleton
    fun provideProofUploader(
        @IoDispatcher io: CoroutineDispatcher,
    ): ProofUploader = ProofUploader(createStorageUploadClient(), io)

    /** El Supabase del entorno (el mismo de la sesión): las URL firmadas de subida tienen que ser suyas. */
    @Provides
    @StorageOrigin
    fun provideStorageOrigin(): HttpUrl = BuildConfig.SUPABASE_URL.toHttpUrl()

    /** Las capturas que no se sabe si llegaron (C1D-003). Una sola instancia: un archivo, un DataStore. */
    @Provides
    @Singleton
    fun provideProofDoubts(
        @ApplicationContext context: Context,
        @IoDispatcher io: CoroutineDispatcher,
    ): ProofDoubts =
        ProofDoubts(
            DataStoreFactory.create(
                serializer = ProofDoubtsSerializer,
                corruptionHandler =
                    ReplaceFileCorruptionHandler<ProofDoubtsSnapshot>(produceNewData = { ProofDoubtsSnapshot() }),
                scope = CoroutineScope(io + SupervisorJob()),
                produceFile = { File(context.filesDir, PROOF_DOUBTS_FILE) },
            ),
        )

    /** Al borrar una cuenta, la limpieza también olvida sus capturas inciertas. */
    @Provides
    @IntoSet
    fun provideProofDoubtsAccountData(doubts: ProofDoubts): AccountScopedData = doubts
}

@Module
@InstallIn(SingletonComponent::class)
internal abstract class PrepayBindings {
    @Binds
    abstract fun bindPrepayGateway(gateway: ApiPrepayGateway): PrepayGateway

    @Binds
    abstract fun bindProofImageEncoder(encoder: AndroidProofImageEncoder): ProofImageEncoder
}
