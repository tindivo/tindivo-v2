package com.tindivo.customer.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class BusinessMonogramTest {
    @Test
    fun `CA5_3 las iniciales son las de las dos primeras palabras con sentido`() {
        assertEquals("FE", monogramOf("La Florencia E2E"))
        assertEquals("BD", monogramOf("Bodega Don Lucho"))
        assertEquals("CT", monogramOf("Chifa Tía Mei"))
        assertEquals("Ñ", monogramOf("Ñam"))
        assertEquals("3H", monogramOf("3 Hermanos"))
    }

    @Test
    fun `CA5_3 sin palabras no hay iniciales y los articulos no cuentan en ninguna caja`() {
        assertEquals("", monogramOf("  "))
        assertEquals("", monogramOf(""))
        assertEquals("", monogramOf("EL de LA y"))
        assertEquals("PS", monogramOf("Pollería del Sol y Jazmín"))
    }

    @Test
    fun `una palabra que no empieza por letra ni digito se salta`() {
        assertEquals("R", monogramOf("& Rico"))
    }
}
