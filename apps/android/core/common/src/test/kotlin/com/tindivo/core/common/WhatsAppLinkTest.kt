package com.tindivo.core.common

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WhatsAppLinkTest {
    @Test
    fun `whatsappDigits deja solo digitos o null`() {
        assertEquals("51987654321", whatsappDigits("+51 987-654-321"))
        assertNull(whatsappDigits("sin numero"))
        assertNull(whatsappDigits(""))
        assertNull(whatsappDigits(null))
    }

    @Test
    fun `whatsappUri es wa me con los digitos`() {
        assertEquals("https://wa.me/51987654321", whatsappUri("+51987654321"))
        assertNull(whatsappUri("+"))
    }

    @Test
    fun `con digitos no ASCII los dos originales difieren y se replican tal cual`() {
        // OrderingMode.whatsappUri filtra con Char.isDigit (Unicode); SupportContact/StoreWhatsapp.whatsappDigits, solo 0-9.
        assertEquals("https://wa.me/٩٨٧", whatsappUri("٩٨٧"))
        assertNull(whatsappDigits("٩٨٧"))
    }

    @Test
    fun `telUri con digitos no ASCII los conserva como el original`() {
        assertEquals("tel:٩٨٧", telUri("٩٨٧"))
    }

    @Test
    fun `telUri conserva el mas y exige algun digito`() {
        assertEquals("tel:+51987654321", telUri("+51 987 654 321"))
        assertNull(telUri("+"))
        assertNull(telUri(""))
    }

    @Test
    fun `whatsappLink codifica el espacio como 20 hex y los acentos en UTF-8`() {
        assertEquals(
            "https://wa.me/51987654321?text=Hola%2C%20necesito%20ayuda%20con%20Tindivo.%20",
            whatsappLink("51987654321", "Hola, necesito ayuda con Tindivo. "),
        )
        assertEquals("https://wa.me/519?text=%C2%BFQu%C3%A9%3F", whatsappLink("519", "¿Qué?"))
    }

    @Test
    fun `whatsappLink escapa el mas literal y el numeral`() {
        assertEquals("https://wa.me/519?text=a%2Bb%20%23TDV-1", whatsappLink("519", "a+b #TDV-1"))
    }
}
