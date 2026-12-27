package com.tindivo.customer.feature.cart

import java.math.BigDecimal
import java.time.Instant

/**
 * La carta vigente del negocio de la bolsa, reducida a lo que la validación necesita (CUS-CRT-005, CUS-CRT-009). La
 * bolsa no conoce los modelos de la carta (una feature no importa de otra): quien la arma es un [CartMenuSource], que
 * en la app real reutiliza el cliente y el mapeo de `catalog` (ver `di/CartMenuModule.kt`).
 */
class CartMenu(
    /** Los platos de la carta por su id en minúsculas. */
    val items: Map<String, CartMenuItem>,
    /** El negocio pasó a modo catálogo: solo recibe pedidos por WhatsApp. */
    val catalogOnly: Boolean,
    /** Si el negocio está cerrado en el instante dado, cuándo abre; `null` si atiende (horario de Lima y jornada). */
    val closedAt: (Instant) -> BagClosed?,
    /** El siguiente momento, después del dado, en que esta carta puede cambiar solo por la hora; `null` si ninguno. */
    val nextChange: (Instant) -> Instant?,
)

/** El negocio de la bolsa está cerrado. Lo mismo que dice su carta: la próxima apertura, si se sabe. */
data class BagClosed(
    /** `HH:MM`, o `null` si no hay próxima apertura o hoy todavía no confirmó que atiende: no se inventa una hora. */
    val opensAt: String?,
    /** 0 = hoy, 1 = mañana… */
    val daysAhead: Int,
    /** «sáb», para cuando no es hoy ni mañana. */
    val opensDay: String?,
    /** Por horario estaría abierto, pero al leer la carta nadie había confirmado que hoy atiende. */
    val notConfirmed: Boolean = false,
)

class CartMenuItem(
    val basePrice: BigDecimal,
    val available: Boolean,
    /** Si el plato se sirve en el instante dado (su franja horaria, en hora de Lima). */
    val servedAt: (Instant) -> Boolean,
    /** El servidor mandó un precio del plato o de una opción que no se puede mostrar. */
    val priceUnavailable: Boolean,
    val groups: List<CartMenuGroup>,
)

class CartMenuGroup(
    val rule: ModifierGroupRule,
    /** El precio de carta de cada opción, por su id. */
    val optionPrices: Map<String, BigDecimal>,
)

/** El resultado de pedir la carta. */
sealed interface CartMenuResult {
    data class Found(
        val menu: CartMenu,
    ) : CartMenuResult

    /** La carta no respondió o no se pudo leer. */
    data object Unavailable : CartMenuResult
}

/** De dónde sale la carta vigente del negocio de la bolsa. */
fun interface CartMenuSource {
    suspend fun menuOf(businessId: String): CartMenuResult
}
