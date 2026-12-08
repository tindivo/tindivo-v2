package com.tindivo.customer.feature.catalog.business

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** N5: en una pantalla más ancha que la columna de 600 dp, la portada no llega a los lados. */
class StatusBarWidthTest {
    @Test
    fun `un telefono no es mas ancho que la columna y una tablet si`() {
        assertFalse(isWiderThanContent(411))
        assertFalse(isWiderThanContent(600))
        assertTrue(isWiderThanContent(753))
        assertTrue(isWiderThanContent(1280))
    }
}
