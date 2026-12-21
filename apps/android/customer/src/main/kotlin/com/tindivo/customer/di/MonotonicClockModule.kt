package com.tindivo.customer.di

import com.tindivo.customer.feature.orders.MonotonicClock
import com.tindivo.customer.feature.orders.monotonicNanos
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

/** El reloj de los plazos del servidor: el que sigue contando con el aparato dormido y no mueve la hora del aparato. */
@Module
@InstallIn(SingletonComponent::class)
internal object MonotonicClockModule {
    @Provides
    fun provideMonotonicClock(): MonotonicClock = MonotonicClock { monotonicNanos() }
}
