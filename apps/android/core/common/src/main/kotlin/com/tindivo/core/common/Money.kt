package com.tindivo.core.common

import java.math.BigDecimal
import java.math.RoundingMode
import java.text.NumberFormat
import java.util.Locale

/** `numeric(10,2)`: dos decimales y diez cifras en total, como `menu_items.base_price` y `additional_price`. */
private const val PRICE_SCALE = 2
private val MAX_MENU_PRICE = BigDecimal("99999999.99")

/**
 * Cadena decimal de dinero de la API (D-39, API-8) con tope de `numeric(10,2)`: de 1 a 8 cifras enteras y exactamente
 * dos decimales, sin signo, sin espacios. Es la variante de `CashRules.kt` (`API_AMOUNT`), la más estricta de las tres.
 */
private val API_AMOUNT = Regex("""\d{1,8}\.\d{2}""")

/**
 * Cadena decimal de dinero de la API SIN tope de cifras enteras: `^\d+\.\d{2}$`. Es la variante de
 * `OrderDisplay.kt` (`API_MONEY`) y de `ReorderViewModel.kt` (`MONEY`), idénticas entre sí.
 */
private val API_AMOUNT_UNBOUNDED = Regex("""^\d+\.\d{2}$""")

/*
 * Diferencias entre las variantes que hoy viven en :customer (medidas, no cambiadas aquí):
 *  - `CashRules.API_AMOUNT` (`\d{1,8}\.\d{2}`, con `matches`) rechaza 9 o más cifras enteras: `123456789.00` no pasa.
 *  - `OrderDisplay.API_MONEY` y `ReorderViewModel.MONEY` (`^\d+\.\d{2}$`) aceptan cualquier cantidad de cifras
 *    enteras: `123456789.00` pasa. Con `matches` el ancla `$` no deja pasar un `\n` final.
 *  - Las tres usan `\d` de Java, que sin `UNICODE_CHARACTER_CLASS` es solo ASCII: ningún dígito árabe ni de ancho
 *    completo pasa, y ninguna acepta signo, espacios ni coma.
 *  - Formato: `Money.kt` (`formatSoles`) y `OrderDisplay.apiMoneyTextOrNull` usan el mismo `NumberFormat` es-PE con
 *    `RoundingMode.UNNECESSARY`; la diferencia es solo la entrada (`BigDecimal` ya con dos decimales, o texto de la API).
 */

/** `true` si [text] es dinero de la API con tope de `numeric(10,2)` (1 a 8 enteros, 2 decimales). */
fun isApiAmount(text: String): Boolean = API_AMOUNT.matches(text)

/** `true` si [text] es dinero de la API con dos decimales y cualquier cantidad de enteros (sin tope de columna). */
fun isApiAmountUnbounded(text: String): Boolean = API_AMOUNT_UNBOUNDED.matches(text)

/** El importe de [text] si es dinero de la API con tope ([isApiAmount]); `null` si no. Nunca pasa por `Double`. */
fun parseApiAmount(text: String): BigDecimal? = if (isApiAmount(text)) BigDecimal(text) else null

/**
 * El texto en pantalla (`S/ 12.50`) de un importe que mandó la API, o `null` si no tiene la forma del contrato
 * ([isApiAmountUnbounded], como `OrderDisplay.apiMoneyTextOrNull`). Solo para mostrar (KT-8): no suma ni redondea.
 */
fun apiAmountTextOrNull(text: String): String? = if (isApiAmountUnbounded(text)) formatSoles(BigDecimal(text)) else null

/** `true` si el importe de la API es mayor que cero; `false` si es ilegible (`OrderDisplay.apiMoneyIsPositive`). */
fun apiAmountIsPositive(text: String): Boolean = isApiAmountUnbounded(text) && BigDecimal(text).signum() > 0

/**
 * El precio de carta [amount] con exactamente dos decimales, o `null` si no es un precio que se pueda mostrar tal
 * cual: negativo, más de ocho cifras enteras o más de dos decimales. Nunca redondea.
 *
 * La magnitud va primero y con `compareTo`, que no cambia la escala: con un exponente extremo (`1e2147483647`)
 * `setScale` lanzaría ArithmeticException. Ya acotado, el cambio de escala es pequeño y exacto.
 */
fun menuPriceOrNull(amount: BigDecimal): BigDecimal? {
    if (amount.signum() < 0 || amount > MAX_MENU_PRICE) return null
    return exactCents(amount)
}

/** `S/ 12.50` en soles de Perú. [exact] ya tiene dos decimales: `UNNECESSARY` no redondea nunca. */
fun formatSoles(exact: BigDecimal): String =
    NumberFormat
        .getCurrencyInstance(Locale.forLanguageTag("es-PE"))
        .apply { roundingMode = RoundingMode.UNNECESSARY }
        .format(exact)

private fun exactCents(amount: BigDecimal): BigDecimal? =
    amount
        .stripTrailingZeros()
        .takeIf { it.scale() <= PRICE_SCALE }
        ?.setScale(PRICE_SCALE, RoundingMode.UNNECESSARY)
