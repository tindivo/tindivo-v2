package com.tindivo.customer.feature.catalog.home

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Un negocio cerrado se ve pero no se abre desde Inicio (CUS-CAT-012). */
class BusinessCardTest {
    private fun card(closed: Boolean) = BusinessCardUi("n", "La Florencia", null, null, null, closed, 25, 35)

    @Test
    fun `la tarjeta de un negocio abierto responde al toque`() {
        assertTrue(cardTappable(card(closed = false)))
    }

    @Test
    fun `la tarjeta de un negocio cerrado no responde al toque`() {
        assertFalse(cardTappable(card(closed = true)))
    }
}
