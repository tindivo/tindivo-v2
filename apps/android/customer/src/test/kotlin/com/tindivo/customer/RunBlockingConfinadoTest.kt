package com.tindivo.customer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** El único archivo de producción que puede usar `runBlocking` (KT-5 de `excepciones.md`). */
private const val ALLOWED_SUFFIX = "core/network/src/main/kotlin/com/tindivo/core/network/BearerAuthInterceptor.kt"

/** Usos de `runBlocking` permitidos en ese archivo, medidos en la cabeza del carril. Solo puede bajar. */
private const val MAX_CALLS_IN_ALLOWED = 2

private val sourceExtensions = setOf("kt", "java")
private val anyMention = Regex("""\brunBlocking\b""")

// `import ...runBlocking as otro`: con un alias las llamadas ya no se llaman runBlocking y no se podrían contar.
private val aliasedImport = Regex("""(?m)^\s*import\s+[\w.`]*\brunBlocking`?\s+as\b""")
private val importLine = Regex("""(?m)^[ \t]*import\b[^\n]*$""")

// Cadenas (triples y simples) y comentarios, de una sola pasada: manda lo que aparece primero, así un `//` dentro de una
// cadena o una comilla dentro de un comentario no se confunden.
private val stringsAndComments =
    Regex("""(?:"{3}[\s\S]*?"{3})|"(?:\\.|[^"\\\n])*"|/\*[\s\S]*?\*/|//[^\n]*""")

/** El código sin imports, comentarios ni cadenas: lo que de verdad se ejecuta. */
private fun codeOnly(source: String): String = source.replace(stringsAndComments, " ").replace(importLine, " ")

/**
 * Qué incumple la regla. [files] va de ruta (con `/`) a contenido, de cada carpeta de producción de `src` en
 * `apps/android`, salvo test, androidTest y testFixtures.
 * - Un import de `runBlocking` con alias (`as`) es una violación en cualquier archivo.
 * - Fuera del archivo permitido, cualquier mención de la palabra `runBlocking` (también un import o un comentario) cuenta.
 * - Dentro, cuenta toda aparición del identificador en el código (no en imports, comentarios ni cadenas), escrita como
 *   se escriba (con tipo, anidado o no, con paréntesis o con llave), y no puede pasar de [MAX_CALLS_IN_ALLOWED].
 */
internal fun runBlockingViolations(files: Map<String, String>): List<String> =
    buildList {
        for ((path, content) in files.toSortedMap()) {
            if (aliasedImport.containsMatchIn(content)) add("$path: import de runBlocking con alias")
            if (path.endsWith(ALLOWED_SUFFIX)) {
                val uses = anyMention.findAll(codeOnly(content)).count()
                if (uses > MAX_CALLS_IN_ALLOWED) add("$path: $uses usos, el tope es $MAX_CALLS_IN_ALLOWED")
            } else if (anyMention.containsMatchIn(content)) {
                add("$path: runBlocking fuera del archivo permitido")
            }
        }
    }

/**
 * Trinquete de KT-5: `runBlocking` solo vive en `BearerAuthInterceptor.kt` (OkHttp es bloqueante y corre en sus hilos;
 * ahí toda espera tiene tope). Un módulo nuevo queda cubierto solo: la tarea de pruebas recibe las carpetas de
 * producción de `src` de todos.
 */
class RunBlockingConfinadoTest {
    private val sample = ALLOWED_SUFFIX

    @Test
    fun `un runBlocking en otro archivo de produccion es una violacion`() {
        val files = mapOf("customer/src/main/kotlin/Otro.kt" to "fun f() = runBlocking { 1 }", sample to "")
        assertEquals(
            listOf("customer/src/main/kotlin/Otro.kt: runBlocking fuera del archivo permitido"),
            runBlockingViolations(files),
        )
    }

    @Test
    fun `un import o el nombre completo tambien cuentan fuera del archivo permitido`() {
        val files =
            mapOf(
                "a/src/main/A.kt" to "import kotlinx.coroutines.runBlocking",
                "a/src/main/B.kt" to "val x = kotlinx.coroutines.runBlocking { 1 }",
            )
        assertEquals(2, runBlockingViolations(files).size)
    }

    @Test
    fun `una tercera llamada en el archivo permitido es una violacion`() {
        val code = "fun f() { runBlocking { 1 }; runBlocking { 2 }; runBlocking(Dispatchers.IO) { 3 } }"
        assertEquals(1, runBlockingViolations(mapOf(sample to code)).size)
    }

    @Test
    fun `dos llamadas en el archivo permitido no lo son, y los comentarios no cuentan`() {
        val code =
            """
            import kotlinx.coroutines.runBlocking
            // runBlocking { esto es un comentario }
            /* runBlocking { y esto tambien } */
            fun f() { runBlocking { 1 }; runBlocking { 2 } }
            """.trimIndent()
        assertEquals(emptyList<String>(), runBlockingViolations(mapOf(sample to code)))
    }

    @Test
    fun `una llamada con tipo explicito, runBlocking de Unit, tambien cuenta`() {
        val code = "fun f() { runBlocking { 1 }; runBlocking<Unit> { }; runBlocking <Int> (Dispatchers.IO) { 3 } }"
        assertEquals(1, runBlockingViolations(mapOf(sample to code)).size)
    }

    @Test
    fun `un import con alias es una violacion en cualquier archivo y sus llamadas en el permitido se cuentan`() {
        val code =
            "import kotlinx.coroutines.runBlocking as rb\n\nfun a() = rb { 1 }\nfun b() = rb { 2 }\nfun c() = rb { 3 }"
        val allowed = runBlockingViolations(mapOf(sample to code))
        assertTrue(allowed.toString(), allowed.any { it.endsWith("import de runBlocking con alias") })
        val other = runBlockingViolations(mapOf("a/src/main/A.kt" to "import kotlinx.coroutines.runBlocking as rb"))
        assertTrue(other.toString(), other.any { it.endsWith("import de runBlocking con alias") })
    }

    @Test
    fun `un generico anidado en el archivo permitido cuenta como uso`() {
        val code =
            "fun a() = runBlocking { 1 }\nfun b() = runBlocking { 2 }\nprivate fun tercera() = runBlocking<List<Int>> { emptyList() }"
        assertEquals(1, runBlockingViolations(mapOf(sample to code)).size)
    }

    @Test
    fun `imports, comentarios y cadenas no cuentan en el archivo permitido`() {
        val code =
            "import kotlinx.coroutines.runBlocking\n" +
                "val a = \"runBlocking { en una cadena // y sigue\"\n" +
                "val b = \"\"\"runBlocking { cadena triple\"\"\"\n" +
                "/* runBlocking { */ fun f() { runBlocking { 1 }; runBlocking { 2 } } // runBlocking { 3 }"
        assertEquals(emptyList<String>(), runBlockingViolations(mapOf(sample to code)))
    }

    @Test
    fun `el arbol real cumple la regla`() {
        val roots =
            checkNotNull(System.getProperty("android.main.sources.dirs")) { "Falta android.main.sources.dirs" }
                .split(File.pathSeparator)
                .filter { it.isNotBlank() }
                .map(::File)
        // Contra el verde vacío: hay al menos los cuatro módulos de hoy (customer, common, network, designsystem).
        assertTrue("solo se recorrieron ${roots.size} carpetas src/main", roots.size >= 4)
        val files =
            roots
                .flatMap { root ->
                    root.walkTopDown().filter { it.isFile && it.extension in sourceExtensions }.toList()
                }.associate { it.absolutePath.replace('\\', '/') to it.readText() }
        assertTrue("no se encontró $ALLOWED_SUFFIX", files.keys.any { it.endsWith(ALLOWED_SUFFIX) })
        assertEquals(emptyList<String>(), runBlockingViolations(files))
    }
}
