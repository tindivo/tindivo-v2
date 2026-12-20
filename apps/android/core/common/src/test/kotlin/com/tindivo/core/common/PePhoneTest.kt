package com.tindivo.core.common

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PePhoneTest {
    @Test
    fun `localPePhone quita +51, 0051 y 51 y deja los 9 digitos`() {
        listOf(
            "987654321",
            "+51987654321",
            "+51 987 654 321",
            "0051987654321",
            "51987654321",
            " 987-654-321 ",
        ).forEach {
            assertEquals(it, "987654321", localPePhone(it))
        }
    }

    @Test
    fun `localPePhone no rellena lo que no cabe`() {
        assertEquals("98765", localPePhone("98765"))
        assertEquals("9876543219999", localPePhone("9876543219999"))
        assertEquals("", localPePhone("+51"))
        assertEquals("", localPePhone(""))
    }

    @Test
    fun `isValidPePhone acepta un celular de 9 digitos que empieza en 9 en cualquier forma admitida`() {
        listOf("987654321", "+51987654321", "0051987654321", "51987654321", "999 888 777").forEach {
            assertTrue(it, isValidPePhone(it))
        }
    }

    @Test
    fun `isValidPePhone rechaza fijos, cortos, largos y digitos no ASCII`() {
        listOf("887654321", "98765432", "9876543210", "012345678", "", "abc", "٩٨٧٦٥٤٣٢١", "９８７６５４３２１").forEach {
            assertFalse(it, isValidPePhone(it))
        }
    }

    @Test
    fun `isLocalPePhone es la variante sin normalizar de PhoneVerifyViewModel`() {
        assertTrue(isLocalPePhone("987654321"))
        assertFalse(isLocalPePhone("+51987654321"))
        assertFalse(isLocalPePhone("987 654 321"))
        assertFalse(isLocalPePhone("887654321"))
        assertFalse(isLocalPePhone("987654321\n"))
    }

    @Test
    fun `normalizePePhoneInput deja solo digitos y nunca mas de 9`() {
        assertEquals("987654321", normalizePePhoneInput("987654321999"))
        assertEquals("987654321", normalizePePhoneInput("+51 987 654 321"))
        assertEquals("9876", normalizePePhoneInput("9876"))
    }

    @Test
    fun `peE164OrNull da +51 mas los 9 digitos o null`() {
        assertEquals("+51987654321", peE164OrNull("987 654 321"))
        assertEquals("+51987654321", peE164OrNull("+51987654321"))
        assertNull(peE164OrNull("887654321"))
        assertNull(peE164OrNull(""))
    }

    @Test
    fun `el celular del vector crear-pedido-recojo es valido y ya viene normalizado`() {
        val phone =
            Json
                .parseToJsonElement(vector("crear-pedido-recojo.json"))
                .jsonObject
                .getValue("cuerpo")
                .jsonObject
                .getValue("customerPhone")
                .jsonPrimitive
                .content
        assertTrue(isValidPePhone(phone))
        assertTrue(isLocalPePhone(phone))
        assertEquals(phone, localPePhone(phone))
    }

    @Test
    fun `CA5_1 displayPePhone da el celular en grupos de tres con +51`() {
        assertEquals("+51 923 642 122", displayPePhone("+51923642122"))
        assertEquals("+51 923 642 122", displayPePhone("923642122"))
        assertEquals("+51 923 642 122", displayPePhone("923 642 122"))
    }

    @Test
    fun `CA5_1 displayPePhone no inventa formato para lo que no es un celular peruano`() {
        assertEquals("+14155550100", displayPePhone("+14155550100"))
        assertEquals("", displayPePhone(""))
    }
}

/** El vector compartido, leído del original en `packages/contracts/fixtures/vectores/` (ver build.gradle.kts). */
internal fun vector(name: String): String =
    requireNotNull(PePhoneTest::class.java.getResourceAsStream("/vectores/$name")) {
        "falta el recurso vectores/$name"
    }.bufferedReader().readText()
