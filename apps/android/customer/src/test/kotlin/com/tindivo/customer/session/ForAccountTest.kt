package com.tindivo.customer.session

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** El sello de cuenta: un dato solo sale para la cuenta con la que se calculó, y para ninguna otra. */
@OptIn(ExperimentalCoroutinesApi::class)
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
        val session = MutableStateFlow<SessionState>(SessionState.SignedIn("A"))
        val opened = source.openedFor(session, "nada") { it }

        assertEquals("de A", opened.value)
        session.value = SessionState.SignedIn("B")
        assertEquals("nada", opened.value)
        session.value = SessionState.SignedIn("A")
        source.value = null
        assertEquals("nada", opened.value)
    }

    @Test
    fun `un colector suscrito deja de ver lo de A al cambiar la cuenta aunque la fuente no emita`() =
        runTest(UnconfinedTestDispatcher()) {
            val source = MutableStateFlow<ForAccount<String>?>(ForAccount.seal("A", "de A"))
            val session = MutableStateFlow<SessionState>(SessionState.SignedIn("A"))
            val seen = mutableListOf<String>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                source.openedFor(session, "nada") { it }.collect { seen += it }
            }

            session.value = SessionState.SignedIn("B")

            assertEquals(listOf("de A", "nada"), seen)
        }
}
