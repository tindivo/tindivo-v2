package com.tindivo.customer.feature.cart

import java.time.Instant
import java.util.Locale

/**
 * Por qué una línea de la bolsa ya no se puede pedir tal cual (CUS-CRT-005). Si pasan varias cosas a la vez, se avisa
 * de la primera según este orden.
 */
enum class LineIssue {
    /** El plato ya no está en la carta. */
    Removed,

    /** El servidor mandó un precio que no se puede mostrar: la línea se enseña con «—» y se debe quitar. */
    PriceUnavailable,

    /** Agotado por ahora. */
    SoldOut,

    /** Fuera de su franja horaria. */
    OutOfWindow,

    /** El precio del plato o de una opción cambió desde que se agregó. */
    PriceChanged,

    /** Una opción elegida ya no existe o la selección ya no cumple las reglas del plato. */
    OptionRemoved,
}

/**
 * Compara [cart] con la carta vigente [menu] en el instante [now] y devuelve la incidencia de cada línea inválida, por
 * firma. Las líneas válidas no aparecen. Solo anticipa: el servidor vuelve a validar al cotizar y al crear el pedido.
 */
internal fun validateCart(
    cart: Cart,
    menu: CartMenu,
    now: Instant,
): Map<String, LineIssue> =
    cart.lines
        .mapNotNull { line ->
            issueOf(line, menu.items[line.itemId.lowercase(Locale.ROOT)], now)?.let { line.signature to it }
        }.toMap()

private fun issueOf(
    line: CartLine,
    item: CartMenuItem?,
    now: Instant,
): LineIssue? =
    when {
        item == null -> LineIssue.Removed
        item.priceUnavailable -> LineIssue.PriceUnavailable
        !item.available -> LineIssue.SoldOut
        !item.servedAt(now) -> LineIssue.OutOfWindow
        line.priceChangedAgainst(item) -> LineIssue.PriceChanged
        line.optionsInvalidAgainst(item) -> LineIssue.OptionRemoved
        else -> null
    }

private fun CartLine.priceChangedAgainst(item: CartMenuItem): Boolean {
    if (basePrice.compareTo(item.basePrice) != 0) return true
    val prices = item.groups.flatMap { it.optionPrices.entries }.associate { it.key.lowercase(Locale.ROOT) to it.value }
    return modifiers.any { chosen ->
        val current = prices[chosen.optionId.lowercase(Locale.ROOT)]
        current != null && current.compareTo(chosen.price) != 0
    }
}

private fun CartLine.optionsInvalidAgainst(item: CartMenuItem): Boolean {
    val groupOf = item.groups.flatMap { group -> group.optionPrices.keys.map { it to group.rule.id } }.toMap()
    val known = groupOf.keys.map { it.lowercase(Locale.ROOT) }.toSet()
    if (modifiers.any { it.optionId.lowercase(Locale.ROOT) !in known }) return true
    return checkModifierSelection(item.groups.map { it.rule }, modifiers.map { it.optionId }, groupOf).isNotEmpty()
}
