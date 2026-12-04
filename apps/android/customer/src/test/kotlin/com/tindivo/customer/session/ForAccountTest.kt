package com.tindivo.customer.session

import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** El sello de cuenta: un dato solo sale para la cuenta con la que se calculó, y para ninguna otra. */
class ForAccountTest {
    @Test
    fun `se abre con la misma cuenta`() {
        assertEquals("dato", ForAccount.seal("A", "dato").openFor("A"))
    }

    @Test
    fun `no se abre con otra cuenta ni con un invitado`() {
        val sealed = ForAccount.seal("A", "dato")

        assertNull(sealed.openFor("B"))
        assertNull(sealed.openFor(null))
    }

    @Test
    fun `lo calculado para un invitado se abre solo para un invitado`() {
        val sealed = ForAccount.seal(null, "dato")

        assertEquals("dato", sealed.openFor(null))
        assertNull(sealed.openFor("A"))
    }

    @Test
    fun `map conserva el sello`() {
        val sealed = ForAccount.seal("A", 2).map { it * 10 }

        assertEquals(20, sealed.openFor("A"))
        assertNull(sealed.openFor("B"))
    }

    @Test
    fun `toString no deja ver el contenido`() {
        assertFalse(ForAccount.seal("A", "secreto-de-A").toString().contains("secreto"))
    }

    @Test
    fun `la vista publica abre el sello con la cuenta de cada lectura`() {
        val source = MutableStateFlow<ForAccount<String>?>(ForAccount.seal("A", "de A"))
        var account: String? = "A"
        val opened = source.openedFor({ account }, "nada") { it }

        assertEquals("de A", opened.value)
        account = "B"
        assertEquals("nada", opened.value)
        account = "A"
        source.value = null
        assertEquals("nada", opened.value)
    }
}
