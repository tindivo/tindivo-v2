package com.tindivo.customer.di

import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.feature.orders.monotonicNanos
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import java.time.Clock
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object ClockModule {
    // La zona da igual: `DishWindow` convierte el instante a hora de Lima.
    @Provides
    fun provideClock(): Clock = Clock.systemUTC()

    @Provides
    @Singleton
    fun provideServerClock(clock: Clock): ServerClock = ServerClock(clock, ::monotonicNanos)
}
