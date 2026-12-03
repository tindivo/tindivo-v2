package com.tindivo.customer.feature

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ImportsEntreFeaturesTest {
    private val cart = "package x\nimport com.tindivo.customer.feature.cart.CartLine\n"

    @Test
    fun `un import de la misma feature no es un cruce`() {
        assertEquals(emptyList<String>(), crossFeatureImports(mapOf("cart/A.kt" to cart)))
    }

    @Test
    fun `un import de otra feature es un cruce y el alias no cuenta`() {
        val files = mapOf("catalog/B.kt" to "import com.tindivo.customer.feature.cart.CartLine as Line\n")
        assertEquals(listOf("catalog/B.kt -> cart.CartLine"), crossFeatureImports(files))
    }

    @Test
    fun `lo suelto en feature es compartido`() {
        val files =
            mapOf(
                "cart/A.kt" to "import com.tindivo.customer.feature.SheetClose\n",
                "Staleness.kt" to "import com.tindivo.customer.feature.cart.CartLine\n",
            )
        assertEquals(emptyList<String>(), crossFeatureImports(files))
    }

    @Test
    fun `un cruce nuevo fuera de la lista congelada falla y dice cual`() {
        val actual = crossFeatureImports(mapOf("catalog/B.kt" to cart))
        val result = ratchet(actual, frozen = emptyList())
        assertTrue(!result.ok)
        assertEquals(listOf("catalog/B.kt -> cart.CartLine"), result.added)
        assertTrue(result.message("x.txt").contains("+ catalog/B.kt -> cart.CartLine"))
    }

    @Test
    fun `una entrada congelada que ya no existe falla y dice que borrar`() {
        val result = ratchet(actual = emptyList(), frozen = listOf("catalog/B.kt -> cart.CartLine"))
        assertTrue(!result.ok)
        assertEquals(listOf("catalog/B.kt -> cart.CartLine"), result.stale)
        assertTrue(result.message("x.txt").contains("- catalog/B.kt -> cart.CartLine"))
    }

    @Test
    fun `el arbol real no tiene mas cruces que la lista congelada`() {
        val root = File("src/main/kotlin/com/tindivo/customer/feature")
        assertTrue("No existe ${root.absolutePath}", root.isDirectory)
        val files =
            root
                .walkTopDown()
                .filter { it.isFile && it.extension == "kt" }
                .associate { it.relativeTo(root).invariantSeparatorsPath to it.readText() }
        val listName = "imports-entre-features.txt"
        val frozen =
            checkNotNull(javaClass.classLoader?.getResource(listName)) { "Falta $listName" }
                .readText()
                .lines()
                .filter { it.isNotBlank() }
        val result = ratchet(crossFeatureImports(files), frozen)
        assertTrue(result.message("src/test/resources/$listName"), result.ok)
    }
}
