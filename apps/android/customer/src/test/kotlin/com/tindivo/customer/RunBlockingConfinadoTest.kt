package com.tindivo.customer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** El único archivo de producción que puede usar `runBlocking` (KT-5 de `excepciones.md`). */
private const val ALLOWED_SUFFIX = "core/network/src/main/kotlin/com/tindivo/core/network/BearerAuthInterceptor.kt"

/** Llamadas a `runBlocking` permitidas en ese archivo, medidas en la cabeza del carril. Solo puede bajar. */
private const val MAX_CALLS_IN_ALLOWED = 2

private val sourceExtensions = setOf("kt", "java")
private val anyMention = Regex("""\brunBlocking\b""")
private val call = Regex("""\brunBlocking\s*(<[^>]*>)?\s*[({]""")
private val blockComment = Regex("""/\*.*?\*/""", RegexOption.DOT_MATCHES_ALL)
private val lineComment = Regex("""//[^\n]*""")

private fun withoutComments(source: String): String = source.replace(blockComment, "").replace(lineComment, "")

/**
 * Qué incumple la regla. [files] va de ruta (con `/`) a contenido, de cada carpeta de producción de `src` en
 * `apps/android`, salvo test, androidTest y testFixtures.
 * Fuera del archivo permitido, cualquier mención de la palabra `runBlocking` (también un import o un comentario) cuenta;
 * dentro, cuentan las llamadas en código y no pueden pasar de [MAX_CALLS_IN_ALLOWED].
 */
internal fun runBlockingViolations(files: Map<String, String>): List<String> =
    buildList {
        for ((path, content) in files.toSortedMap()) {
            if (path.endsWith(ALLOWED_SUFFIX)) {
                val calls = call.findAll(withoutComments(content)).count()
                if (calls > MAX_CALLS_IN_ALLOWED) add("$path: $calls llamadas, el tope es $MAX_CALLS_IN_ALLOWED")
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
