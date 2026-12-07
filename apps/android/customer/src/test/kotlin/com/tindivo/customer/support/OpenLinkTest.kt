package com.tindivo.customer.support

import android.content.ActivityNotFoundException
import androidx.compose.ui.platform.UriHandler
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Abrir un enlace sin app que lo atienda (tablet sin marcador, sin WhatsApp) no cierra la app: se avisa. */
class OpenLinkTest {
    private class FakeHandler(
        private val failure: Throwable? = null,
    ) : UriHandler {
        val opened = mutableListOf<String>()

        override fun openUri(uri: String) {
            failure?.let { throw it }
            opened += uri
        }
    }

    @Test
    fun `un enlace que se abre devuelve true y no avisa`() {
        val handler = FakeHandler()
        var warned = 0
        assertTrue(handler.openSafely("tel:+51999999999") { warned++ })
        assertEquals(listOf("tel:+51999999999"), handler.opened)
        assertEquals(0, warned)
    }

    @Test
    fun `sin app que lo atienda avisa y no lanza (IllegalArgumentException)`() {
        var warned = 0
        assertFalse(FakeHandler(IllegalArgumentException("sin app")).openSafely("tel:1") { warned++ })
        assertEquals(1, warned)
    }

    @Test
    fun `sin app que lo atienda avisa y no lanza (ActivityNotFoundException)`() {
        var warned = 0
        assertFalse(FakeHandler(ActivityNotFoundException()).openSafely("https://wa.me/1") { warned++ })
        assertEquals(1, warned)
    }
}
