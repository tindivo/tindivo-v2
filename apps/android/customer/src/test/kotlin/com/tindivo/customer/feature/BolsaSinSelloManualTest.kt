package com.tindivo.customer.feature

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/**
 * Trinquete de la bolsa sellada: lo que `CartStore.cart` y los resultados de Reorder entregan va con el sello de la cuenta
 * ([com.tindivo.customer.session.ForAccount]), y una caché solo guarda eso. Falla con dos formas (de texto, no una
 * garantía): abrir el sello ANTES de una caché (`... openFor(...) ...stateIn(` o `shareIn(`) y exponer sin sello un flujo
 * de `ForAccount` (un `val` público de tipo `Flow<ForAccount...>` o `StateFlow<ForAccount...>`). Lo correcto es guardar el
 * sellado en una caché privada y publicar `openedFor(...)`.
 */
internal fun sealLeaks(files: Map<String, String>): List<String> =
    files
        .filterKeys { !it.startsWith("session/") && !it.endsWith("CartStore.kt") }
        .flatMap { (name, content) ->
            declarations(content).filter { isLeak(it) }.map { "$name: ${it.lines().first().trim()}" }
        }

/** Cada declaración: desde `val `/`fun ` hasta la siguiente en la misma sangría; basta para ver su cadena de llamadas. */
private fun declarations(content: String): List<String> =
    declarationStart
        .findAll(content)
        .map { it.value }
        .toList()

private const val MODIFIER = """(?:(?:private|internal|public|protected)\s+)?"""

/** Mismo patrón de siempre, en tres trozos: el inicio, lo que sigue hasta el borde y el borde (otra declaración o `\z`). */
private val declarationStart =
    Regex(
        """(?m)^\s*""" + MODIFIER + """(?:val|var|fun)\s[\s\S]*?""" +
            """(?=^\s*""" + MODIFIER + """(?:val|var|fun|@|/\*\*)\s|\z)""",
    )

private val openThenCache = Regex("""openFor\s*\([\s\S]*?\.\s*(?:stateIn|shareIn)\s*\(""")
private val publicSealed = Regex("""^\s*(?:public\s+)?(?:val|var)\s+\w+\s*:\s*(?:State)?Flow<ForAccount""")

private fun isLeak(declaration: String): Boolean {
    val head = declaration.lines().first()
    return openThenCache.containsMatchIn(declaration) ||
        (publicSealed.containsMatchIn(head) && !Regex("""^\s*(?:private|internal)""").containsMatchIn(head))
}

class BolsaSinSelloManualTest {
    private fun sources(): File =
        File(checkNotNull(System.getProperty("customer.sources.dir")) { "Falta customer.sources.dir" })

    @Test
    fun `una cache que abre el sello antes de guardar se detecta`() {
        val bad =
            """
            val state: StateFlow<Int> =
                store.cart
                    .map { it.openFor(account)?.cart?.count ?: 0 }
                    .stateIn(scope, SharingStarted.Eagerly, 0)
            """.trimIndent()

        assertEquals(1, sealLeaks(mapOf("feature/x/X.kt" to bad)).size)
    }

    @Test
    fun `un flujo sellado publico se detecta y uno privado no`() {
        val bad = "val cart: StateFlow<ForAccount<Int>?> = cached"
        val good = "private val cached: StateFlow<ForAccount<Int>?> = cart"

        assertEquals(1, sealLeaks(mapOf("feature/x/X.kt" to bad)).size)
        assertEquals(0, sealLeaks(mapOf("feature/x/X.kt" to good)).size)
    }

    @Test
    fun `la forma correcta no se marca`() {
        val good =
            """
            private val cached: StateFlow<ForAccount<Int>?> =
                store.cart.map { s -> s.map { it.cart?.count ?: 0 } }.stateIn(scope, started, null)

            val count: StateFlow<Int> = cached.openedFor(session.state, 0) { it }
            """.trimIndent()

        assertEquals(emptyList<String>(), sealLeaks(mapOf("feature/x/X.kt" to good)))
    }

    @Test
    fun `ningun archivo de feature guarda en cache una bolsa ya abierta ni expone un flujo sellado`() {
        val root = sources()
        val files =
            root
                .walkTopDown()
                .filter { it.isFile && it.extension == "kt" }
                .associate { it.relativeTo(root).invariantSeparatorsPath to it.readText() }

        assertEquals(emptyList<String>(), sealLeaks(files))
    }
}
