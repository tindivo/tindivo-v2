package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.AddressRepository
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.CatalogRepository
import com.tindivo.core.network.CheckoutRepository
import com.tindivo.core.network.CustomerRepository
import com.tindivo.core.network.generated.model.GetBusiness200ResponseDataBusiness
import com.tindivo.core.network.generated.model.GetCustomerProfile200ResponseData
import com.tindivo.core.network.isProfileMissing
import com.tindivo.customer.feature.catalog.business.ScheduleDayUi
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import javax.inject.Inject

private const val TRUSTED = "trusted"

/** Cuántas páginas del historial se miran para encontrar el pedido que bloquea. */
private const val MAX_ORDER_PAGES = 5

/** Lo que el checkout necesita saber antes de pintar: el perfil, las direcciones y, si se pudo, el negocio y el último pago. */
data class CheckoutData(
    val profile: GetCustomerProfile200ResponseData,
    val addresses: List<AddressUi>,
    val business: GetBusiness200ResponseDataBusiness?,
    /** Horario de la carta (para decir a qué hora cierra el local en un recojo). */
    val schedule: List<ScheduleDayUi> = emptyList(),
    val openingConfirmed: Boolean? = null,
    /** `paymentIntent` del pedido más reciente (D-50), o `null` si no hay o no se pudo leer. */
    val lastIntent: String?,
    /** `GET /customer/payment-options` dijo `trusted`; `false` si no hay compra previa o no se pudo leer. */
    val previousPurchase: Boolean = false,
)

sealed interface LoadOutcome {
    data class Loaded(
        val data: CheckoutData,
    ) : LoadOutcome

    data class Failed(
        val error: AppError,
    ) : LoadOutcome

    /** La cuenta aún no tiene perfil (404 `customer_profile_not_found`): falta el nombre, no es un fallo de carga. */
    data object ProfileMissing : LoadOutcome
}

/**
 * Lee en paralelo lo que pinta el checkout. El perfil y las direcciones son imprescindibles: sin ellos no se sabe a
 * quién se entrega ni si está bloqueado. El negocio (recojo, tiempo de llegada) y el último pedido solo mejoran la
 * pantalla: si fallan, el checkout sigue sin ellos (sin recojo y sin pago por defecto). Perfil, direcciones y último
 * pedido son de la cuenta: salen con su token ([accountId]) o no salen.
 */
class CheckoutLoader
    @Inject
    constructor(
        private val customer: CustomerRepository,
        private val addresses: AddressRepository,
        private val catalog: CatalogRepository,
        private val checkout: CheckoutRepository,
    ) {
        /**
         * Solo las direcciones, después de crear, corregir o borrar una desde la hoja; `null` si no se pudo leer. Sale
         * con el token de [accountId] o no sale.
         */
        suspend fun addresses(accountId: String): List<AddressUi>? =
            (addresses.list(accountId) as? ApiResult.Success)?.data?.items?.map { it.toAddressUi() }

        /** Solo el perfil, después de verificar el celular desde la hoja; `null` si no se pudo leer. Atado a [accountId]. */
        suspend fun profile(accountId: String): GetCustomerProfile200ResponseData? =
            (customer.profile(accountId) as? ApiResult.Success)?.data

        /**
         * El `id` del pedido [shortId] de [accountId], buscado en sus pedidos (del más reciente al más antiguo, hasta
         * [MAX_ORDER_PAGES] páginas); `null` si no aparece o no se pudo leer. El 409 del bloqueo por pago solo trae el
         * `short_id`: cuando traiga el `id`, esto sobra.
         */
        suspend fun orderIdOf(
            accountId: String,
            shortId: String,
        ): String? {
            var cursor: String? = null
            var pages = 0
            do {
                val page = (customer.orders(cursor, accountId) as? ApiResult.Success)?.data
                val found = page?.items?.firstOrNull { it.shortId == shortId }
                if (found != null) return found.id.toString()
                cursor = page?.nextCursor
                pages++
            } while (cursor != null && pages < MAX_ORDER_PAGES)
            return null
        }

        suspend fun load(
            accountId: String,
            businessId: String,
        ): LoadOutcome =
            coroutineScope {
                val profile = async { customer.profile(accountId) }
                val saved = async { addresses.list(accountId) }
                val business = async { catalog.business(businessId) }
                val orders = async { customer.orders(null, accountId) }
                val options = async { checkout.paymentOptions(accountId) }
                val profileResult = profile.await()
                val savedResult = saved.await()
                val businessData = (business.await() as? ApiResult.Success)?.data
                when {
                    profileResult is ApiResult.Failure && profileResult.error.isProfileMissing() -> {
                        LoadOutcome.ProfileMissing
                    }

                    profileResult is ApiResult.Failure -> {
                        LoadOutcome.Failed(profileResult.error)
                    }

                    savedResult is ApiResult.Failure -> {
                        LoadOutcome.Failed(savedResult.error)
                    }

                    else -> {
                        LoadOutcome.Loaded(
                            CheckoutData(
                                profile = (profileResult as ApiResult.Success).data,
                                addresses = (savedResult as ApiResult.Success).data.items.map { it.toAddressUi() },
                                business = businessData?.business,
                                schedule =
                                    businessData?.schedule.orEmpty().map {
                                        ScheduleDayUi(
                                            it.dayOfWeek,
                                            it.isOpen,
                                            it.shift1Start,
                                            it.shift1End,
                                            it.shift2Start,
                                            it.shift2End,
                                        )
                                    },
                                openingConfirmed = businessData?.openingConfirmed,
                                lastIntent =
                                    (orders.await() as? ApiResult.Success)
                                        ?.data
                                        ?.items
                                        ?.firstOrNull()
                                        ?.paymentIntent,
                                previousPurchase =
                                    (options.await() as? ApiResult.Success)?.data?.reason == TRUSTED,
                            ),
                        )
                    }
                }
            }
    }
