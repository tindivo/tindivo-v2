package com.tindivo.core.common

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigDecimal

class MoneyTest {
    // Variante `CashRules.API_AMOUNT`: 1 a 8 enteros, 2 decimales.
    @Test
    fun `isApiAmount acepta de 1 a 8 enteros con dos decimales`() {
        listOf("0.00", "12.50", "99999999.99", "1.05").forEach { assertTrue(it, isApiAmount(it)) }
    }

    @Test
    fun `isApiAmount rechaza 9 enteros, un decimal, tres decimales, signo, coma, espacios y digitos no ASCII`() {
        listOf(
            "123456789.00",
            "12.5",
            "12.500",
            "12",
            "-1.00",
            "+1.00",
            "1,50",
            " 1.00",
            "1.00 ",
            "1.00\n",
            ".50",
            "",
            "١٢.٥٠",
            "１２.５０",
        ).forEach { assertFalse(it, isApiAmount(it)) }
    }

    // Variante `OrderDisplay.API_MONEY` y `ReorderViewModel.MONEY`: `^\d+\.\d{2}$`, sin tope de enteros.
    @Test
    fun `isApiAmountUnbounded acepta cualquier cantidad de enteros`() {
        listOf("0.00", "12.50", "99999999.99", "123456789.00", "1".repeat(30) + ".00").forEach {
            assertTrue(it, isApiAmountUnbounded(it))
        }
    }

    @Test
    fun `isApiAmountUnbounded rechaza lo mismo que la estricta salvo el tope de enteros`() {
        listOf(
            "12.5",
            "12.500",
            "12",
            "-1.00",
            "+1.00",
            "1,50",
            " 1.00",
            "1.00 ",
            "1.00\n",
            ".50",
            "",
            "١٢.٥٠",
            "１２.５０",
        ).forEach { assertFalse(it, isApiAmountUnbounded(it)) }
    }

    @Test
    fun `la unica diferencia entre las dos variantes es el tope de 8 enteros`() {
        assertTrue(isApiAmountUnbounded("123456789.00"))
        assertFalse(isApiAmount("123456789.00"))
        assertTrue(isApiAmount("12345678.00") && isApiAmountUnbounded("12345678.00"))
    }

    @Test
    fun `parseApiAmount devuelve el BigDecimal exacto o null`() {
        assertEquals(BigDecimal("12.50"), parseApiAmount("12.50"))
        assertNull(parseApiAmount("12.5"))
        assertNull(parseApiAmount("123456789.00"))
    }

    @Test
    fun `apiAmountTextOrNull da el texto en pantalla o null`() {
        // El texto exacto, con su espacio: el de es-PE es NBSP (U+00A0); los tests de :customer lo normalizan a ' '.
        assertEquals("S/ 12.50", apiAmountTextOrNull("12.50"))
        assertEquals("S/ 12.50", apiAmountTextOrNull("12.50")?.replace(' ', ' '))
        assertEquals("S/ 1,234.00", apiAmountTextOrNull("1234.00"))
        assertEquals("S/ 123,456,789.00", apiAmountTextOrNull("123456789.00"))
        assertNull(apiAmountTextOrNull("12.5"))
        assertNull(apiAmountTextOrNull("abc"))
    }

    @Test
    fun `apiAmountIsPositive es falso en cero y en lo ilegible`() {
        assertTrue(apiAmountIsPositive("2.50"))
        assertFalse(apiAmountIsPositive("0.00"))
        assertFalse(apiAmountIsPositive("-2.50"))
        assertFalse(apiAmountIsPositive("2.5"))
    }

    @Test
    fun `formatSoles da dos decimales y el simbolo de soles`() {
        // Literales exactos: lo que esperan los tests de :customer (con NBSP normalizado a ' ': ver CartStoreTest).
        assertEquals("S/ 12.50", formatSoles(BigDecimal("12.50")))
        assertEquals("S/ 12.50", formatSoles(BigDecimal("12.50")).replace(' ', ' '))
        assertEquals("S/ 1,234.00", formatSoles(BigDecimal("1234.00")).replace(' ', ' '))
        assertEquals("S/ 0.00", formatSoles(BigDecimal("0.00")).replace(' ', ' '))
    }

    @Test(expected = ArithmeticException::class)
    fun `formatSoles nunca redondea`() {
        formatSoles(BigDecimal("12.505"))
    }

    @Test
    fun `menuPriceOrNull normaliza a dos decimales y no redondea`() {
        assertEquals(BigDecimal("12.50"), menuPriceOrNull(BigDecimal("12.5")))
        assertEquals(BigDecimal("12.00"), menuPriceOrNull(BigDecimal("1.2E+1")))
        assertEquals(BigDecimal("0.00"), menuPriceOrNull(BigDecimal.ZERO))
        assertEquals(BigDecimal("99999999.99"), menuPriceOrNull(BigDecimal("99999999.99")))
        assertNull(menuPriceOrNull(BigDecimal("12.505")))
        assertNull(menuPriceOrNull(BigDecimal("-0.01")))
        assertNull(menuPriceOrNull(BigDecimal("100000000.00")))
    }

    @Test
    fun `menuPriceOrNull con un exponente extremo no lanza`() {
        assertNull(menuPriceOrNull(BigDecimal("1e2147483647")))
    }
}
