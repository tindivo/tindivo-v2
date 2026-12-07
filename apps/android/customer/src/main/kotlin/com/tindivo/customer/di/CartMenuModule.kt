package com.tindivo.customer.di

import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.CatalogRepository
import com.tindivo.customer.feature.cart.CartMenu
import com.tindivo.customer.feature.cart.CartMenuGroup
import com.tindivo.customer.feature.cart.CartMenuItem
import com.tindivo.customer.feature.cart.CartMenuResult
import com.tindivo.customer.feature.cart.CartMenuSource
import com.tindivo.customer.feature.cart.ModifierGroupRule
import com.tindivo.customer.feature.catalog.business.BusinessDetailUi
import com.tindivo.customer.feature.catalog.business.MenuItemUi
import com.tindivo.customer.feature.catalog.business.OpenStatus
import com.tindivo.customer.feature.catalog.business.openStatus
import com.tindivo.customer.feature.catalog.business.toDetail
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import java.util.Locale
import javax.inject.Singleton

/**
 * La carta de la bolsa sale del mismo cliente y del mismo mapeo que la carta de `catalog` (precio ilegible, franja de
 * Lima, horario): aquí solo se traduce a los tipos de la bolsa, sin repetir ninguna regla.
 */
class CatalogCartMenuSource(
    private val catalog: CatalogRepository,
) : CartMenuSource {
    override suspend fun menuOf(businessId: String): CartMenuResult =
        when (val result = catalog.business(businessId)) {
            is ApiResult.Success -> {
                result.data.toDetail()?.let { CartMenuResult.Found(it.toCartMenu()) } ?: CartMenuResult.Unavailable
            }

            is ApiResult.Failure -> {
                CartMenuResult.Unavailable
            }
        }
}

internal fun BusinessDetailUi.toCartMenu(): CartMenu =
    CartMenu(
        items = categories.flatMap { it.items }.associate { it.id.lowercase(Locale.ROOT) to it.toCartMenuItem() },
        catalogOnly = catalogOnly,
        isOpenAt = { now -> openStatus(schedule, now, openingConfirmed) !is OpenStatus.Closed },
    )

private fun MenuItemUi.toCartMenuItem(): CartMenuItem =
    CartMenuItem(
        basePrice = basePrice,
        available = available,
        servedAt = { now -> window.isOpenAt(now) },
        priceUnavailable = priceUnavailable,
        groups =
            modifierGroups.map { group ->
                CartMenuGroup(
                    rule =
                        ModifierGroupRule(
                            group.id,
                            group.name,
                            group.selectionType,
                            group.isRequired,
                            group.minSelections,
                            group.maxSelections,
                        ),
                    optionPrices = group.options.associate { it.id to it.price },
                )
            },
    )

@Module
@InstallIn(SingletonComponent::class)
object CartMenuModule {
    @Provides
    @Singleton
    fun provideCartMenuSource(catalog: CatalogRepository): CartMenuSource = CatalogCartMenuSource(catalog)
}
