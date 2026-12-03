package com.tindivo.customer.feature

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Trinquete de imports entre features. La regla vive en `AGENTS.md` (Convenciones de código): «vertical slicing por
 * feature (una feature no importa de otra; lo común sube a `lib/` o `packages/`)». La lista congelada solo puede
 * encoger: un cruce nuevo o una entrada obsoleta hacen fallar la prueba.
 */
class ImportsEntreFeaturesTest {
    private val cartImport = "package x\nimport com.tindivo.customer.feature.cart.CartLine\n"
    private val cartFile = "cart/CartLine.kt" to "package x\n"

    @Test
    fun `un import de la misma feature no es un cruce`() {
        assertEquals(emptyList<String>(), crossFeatureImports(mapOf("cart/A.kt" to cartImport)))
    }

    @Test
    fun `un import de otra feature es un cruce y el alias no cuenta`() {
        val files =
            mapOf(
                cartFile,
                "catalog/B.kt" to "import com.tindivo.customer.feature.cart.CartLine as Line\n",
            )
        assertEquals(listOf("catalog/B.kt -> cart.CartLine"), crossFeatureImports(files))
    }

    @Test
    fun `lo suelto en feature es compartido`() {
        val files =
            mapOf(
                cartFile,
                "cart/A.kt" to "import com.tindivo.customer.feature.SheetClose\n",
                "Staleness.kt" to "import com.tindivo.customer.feature.cart.CartLine\n",
            )
        assertEquals(emptyList<String>(), crossFeatureImports(files))
    }

    @Test
    fun `una funcion suelta en minuscula de feature no es un cruce`() {
        val files =
            mapOf(
                "cart/A.kt" to "import com.tindivo.customer.feature.isStale\n",
                "catalog/B.kt" to "package x\n",
            )
        assertEquals(emptyList<String>(), crossFeatureImports(files))
    }

    @Test
    fun `las lineas de comentario y las vacias de la lista se ignoran`() {
        assertEquals(listOf("a -> b.C"), parseFrozen("# regla\n\n a -> b.C \n# otro\n"))
    }

    @Test
    fun `un cruce nuevo fuera de la lista congelada falla y dice cual`() {
        val actual = crossFeatureImports(mapOf(cartFile, "catalog/B.kt" to cartImport))
        val result = ratchet(actual, frozen = emptyList())
        assertFalse(result.ok)
        assertEquals(listOf("catalog/B.kt -> cart.CartLine"), result.added)
        assertTrue(result.message("x.txt").contains("+ catalog/B.kt -> cart.CartLine"))
    }

    @Test
    fun `una entrada congelada que ya no existe falla y dice que borrar`() {
        val result = ratchet(actual = emptyList(), frozen = listOf("catalog/B.kt -> cart.CartLine"))
        assertFalse(result.ok)
        assertEquals(listOf("catalog/B.kt -> cart.CartLine"), result.stale)
        assertTrue(result.message("x.txt").contains("- catalog/B.kt -> cart.CartLine"))
    }

    @Test
    fun `el arbol real no tiene mas cruces que la lista congelada`() {
        val root = File(checkNotNull(System.getProperty("feature.sources.dir")) { "Falta feature.sources.dir" })
        assertTrue("No existe ${root.absolutePath}", root.isDirectory)
        val files =
            root
                .walkTopDown()
                .filter { it.isFile && it.extension == "kt" }
                .associate { it.relativeTo(root).invariantSeparatorsPath to it.readText() }
        val listName = "imports-entre-features.txt"
        val frozen =
            parseFrozen(
                checkNotNull(javaClass.classLoader?.getResource(listName)) { "Falta $listName" }.readText(),
            )
        val result = ratchet(crossFeatureImports(files), frozen)
        assertTrue(result.message("src/test/resources/$listName"), result.ok)
    }
}
