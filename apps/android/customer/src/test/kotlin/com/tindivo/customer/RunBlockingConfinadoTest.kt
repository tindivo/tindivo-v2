package com.tindivo.customer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** El único archivo de producción que puede nombrar `runBlocking` (KT-5 de `excepciones.md`). */
private const val ALLOWED_SUFFIX = "core/network/src/main/kotlin/com/tindivo/core/network/BearerAuthInterceptor.kt"

/**
 * Apariciones CRUDAS de la palabra `runBlocking` en ese archivo, medidas en la cabeza del carril: el import, dos
 * llamadas y dos comentarios. Solo puede bajar; se cuenta todo, también comentarios, KDoc y cadenas.
 */
private const val MAX_RAW_MENTIONS_IN_ALLOWED = 5

private val sourceExtensions = setOf("kt", "java")
private val anyMention = Regex("""\brunBlocking\b""")

// `import ...runBlocking as otro`: con un alias las llamadas ya no se llaman runBlocking y no se podrían contar.
private val aliasedImport = Regex("""(?m)^\s*import\s+[\w.`]*\brunBlocking`?\s+as\b""")

/**
 * Qué incumple la regla. [files] va de ruta (con `/`) a contenido, de cada carpeta de producción de `src` en
 * `apps/android`, salvo test, androidTest y testFixtures.
 * - Un import de `runBlocking` con alias (`as`) es una violación en cualquier archivo.
 * - Fuera del archivo permitido, cualquier mención de la palabra `runBlocking` es una violación.
 * - Dentro, se cuentan TODAS las apariciones crudas de la palabra en el texto completo (imports, comentarios, KDoc y
 *   cadenas incluidos; no se quita nada) y no pueden pasar de [MAX_RAW_MENTIONS_IN_ALLOWED].
 *
 * Es conservador a propósito: no analiza el código, así que ninguna forma de escribir la llamada (con tipo, referencia
 * `::runBlocking`, nombre completo, dentro de una plantilla de cadena, tras un literal de carácter) lo burla. Un comentario
 * nuevo que nombre la palabra da un falso positivo y se resuelve a la vista.
 *
 * RESIDUO que no detecta: un envoltorio que reemplace uno de los usos existentes (por ejemplo, otra función que llame a
 * `runBlocking` en su lugar) mantiene el conteo. Eso exige cambiar el archivo permitido, y ese cambio se ve en la revisión.
 */
internal fun runBlockingViolations(files: Map<String, String>): List<String> =
    buildList {
        for ((path, content) in files.toSortedMap()) {
            if (aliasedImport.containsMatchIn(content)) add("$path: import de runBlocking con alias")
            val mentions = anyMention.findAll(content).count()
            if (path.endsWith(ALLOWED_SUFFIX)) {
                if (mentions > MAX_RAW_MENTIONS_IN_ALLOWED) {
                    add("$path: $mentions apariciones de runBlocking, el tope es $MAX_RAW_MENTIONS_IN_ALLOWED")
                }
            } else if (mentions > 0) {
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

    // El archivo permitido de hoy tiene 5 apariciones crudas: el import, dos comentarios y dos llamadas.
    private val baseline =
        "import kotlinx.coroutines.runBlocking\n" +
            "// runBlocking uno\n" +
            "// runBlocking dos\n" +
            "fun a() = runBlocking { 1 }\n" +
            "fun b() = runBlocking { 2 }\n"

    private fun assertEvasionDetected(evasion: String) {
        assertEquals(emptyList<String>(), runBlockingViolations(mapOf(sample to baseline)))
        val violations = runBlockingViolations(mapOf(sample to baseline + evasion))
        assertTrue("no se detecto: $evasion", violations.isNotEmpty())
    }

    @Test
    fun `un runBlocking en otro archivo de produccion es una violacion`() {
        val files = mapOf("customer/src/main/kotlin/Otro.kt" to "fun f() = runBlocking { 1 }", sample to "")
        assertEquals(
            listOf("customer/src/main/kotlin/Otro.kt: runBlocking fuera del archivo permitido"),
            runBlockingViolations(files),
        )
    }

    @Test
    fun `un import, un comentario o el nombre completo tambien cuentan fuera del archivo permitido`() {
        val files =
            mapOf(
                "a/src/main/A.kt" to "import kotlinx.coroutines.runBlocking",
                "a/src/main/B.kt" to "val x = kotlinx.coroutines.runBlocking { 1 }",
                "a/src/main/C.kt" to "// no usar runBlocking aqui",
            )
        assertEquals(3, runBlockingViolations(files).size)
    }

    @Test
    fun `el archivo permitido con su conteo actual no es una violacion`() {
        assertEquals(emptyList<String>(), runBlockingViolations(mapOf(sample to baseline)))
    }

    @Test
    fun `un comentario nuevo que nombre la palabra en el archivo permitido es un falso positivo aceptado`() {
        val violations = runBlockingViolations(mapOf(sample to baseline + "// otro runBlocking\n"))
        assertEquals(1, violations.size)
    }

    @Test
    fun `un import con alias es una violacion en cualquier archivo`() {
        val other = runBlockingViolations(mapOf("a/src/main/A.kt" to "import kotlinx.coroutines.runBlocking as rb"))
        assertTrue(other.toString(), other.any { it.endsWith("import de runBlocking con alias") })
        val allowed = runBlockingViolations(mapOf(sample to "import kotlinx.coroutines.runBlocking as rb"))
        assertTrue(allowed.toString(), allowed.any { it.endsWith("import de runBlocking con alias") })
    }

    @Test
    fun `evasion 1, un alias de import con tres llamadas`() {
        assertEvasionDetected(
            "import kotlinx.coroutines.runBlocking as rb\nfun c() = rb { 3 }\nfun d() = rb { 4 }\nfun e() = rb { 5 }\n",
        )
    }

    @Test
    fun `evasion 2, una tercera llamada con generico anidado`() {
        assertEvasionDetected("private fun tercera() = runBlocking<List<Int>> { emptyList() }\n")
    }

    @Test
    fun `evasion 3, una llamada dentro de una plantilla de cadena`() {
        assertEvasionDetected("val x = \"\${runBlocking { 3 }}\"\n")
    }

    @Test
    fun `evasion 4, un literal de caracter con comilla seguido de una llamada`() {
        assertEvasionDetected("val q = '\"'; val y = runBlocking { 3 }; val z = \"cierra\"\n")
    }

    @Test
    fun `evasion 5, una referencia a la funcion`() {
        assertEvasionDetected("val f = ::runBlocking\n")
    }

    @Test
    fun `evasion 6, el nombre totalmente calificado`() {
        assertEvasionDetected("val v = kotlinx.coroutines.runBlocking { 3 }\n")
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
