package com.tindivo.customer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Uno de los dos archivos de producción que pueden nombrar `runBlocking` (las dos filas KT-5 de `excepciones.md`), por
 * su ruta EXACTA relativa a la raíz de `apps/android`: otro archivo con el mismo nombre, o con esa ruta bajo otro
 * prefijo, no lo es. Sus líneas son [PINNED_LINES].
 */
private const val ALLOWED_PATH = "core/network/src/main/kotlin/com/tindivo/core/network/BearerAuthInterceptor.kt"

/**
 * El otro archivo permitido: el callback de FCM (`onMessageReceived`), bloqueante por contrato (fila KT-5 del
 * 2026-12-05). Las mismas reglas y la misma ruta exacta. Sus líneas son [PUSH_SERVICE_PINNED_LINES].
 */
private const val PUSH_SERVICE_PATH = "customer/src/main/kotlin/com/tindivo/customer/push/PushService.kt"

/**
 * Las ÚNICAS líneas del archivo permitido (sin espacios en los extremos) que pueden contener la palabra `runBlocking`,
 * con cuántas apariciones lleva cada una: el import, dos llamadas y dos comentarios, medidos en la cabeza del carril.
 * Solo puede bajar: una línea de esta lista que ya no exista en el archivo también es una violación, para forzar a
 * quitarla de aquí.
 */
private val PINNED_LINES: Map<String, Int> =
    mapOf(
        "import kotlinx.coroutines.runBlocking" to 1,
        "// petición espera aquí (fuera del candado de la sesión) en vez de fal" +
            "lar. runBlocking es válido porque OkHttp corre" to 1,
        "// canceló la llamada (runBlocking no se entera) y soltar el hilo. Si " +
            "la aceptación no se confirma, la sesión se" to 1,
        "resolved = runBlocking { withTimeoutOrNull(WAIT_SLICE_MILLIS) { source" +
            ".awaitTermsResolution() } }" to 1,
        "runBlocking {" to 1,
    )

/**
 * Las ÚNICAS líneas de [PUSH_SERVICE_PATH] que pueden contener la palabra: el import y UNA llamada, la de
 * `onMessageReceived` (con su tope `withTimeoutOrNull`). Solo puede bajar, como [PINNED_LINES].
 */
private val PUSH_SERVICE_PINNED_LINES: Map<String, Int> =
    mapOf(
        "import kotlinx.coroutines.runBlocking" to 1,
        "runBlocking {" to 1,
    )

/** Ruta exacta de cada archivo permitido → sus líneas fijadas. Cada lista vale solo para su archivo. */
private val ALLOWED_FILES: Map<String, Map<String, Int>> =
    mapOf(
        ALLOWED_PATH to PINNED_LINES,
        PUSH_SERVICE_PATH to PUSH_SERVICE_PINNED_LINES,
    )

private val sourceExtensions = setOf("kt", "java")
private val anyMention = Regex("""\brunBlocking\b""")

// `BuildersKt` es la clase donde Kotlin compila `runBlocking`: llamarla por ahí (desde Java, o con el nombre completo)
// esquiva la palabra. Se prohíbe en cualquier archivo.
private val buildersMention = Regex("""\bBuildersKt\b""")

// `import ...runBlocking as otro`: con un alias las llamadas ya no se llaman runBlocking y no se podrían contar.
private val aliasedImport = Regex("""(?m)^\s*import\s+[\w.`]*\brunBlocking`?\s+as\b""")

// `import kotlinx.coroutines.*`: trae runBlocking sin nombrarlo en el import y esconde el uso detrás de otras líneas.
private val starImport = Regex("""(?m)^\s*import\s+kotlinx\s*\.\s*coroutines\s*\.\s*\*""")

/**
 * Qué incumple la regla. [files] va de ruta (con `/`) a contenido, de cada carpeta de producción de `src` en
 * `apps/android`, salvo test, androidTest y testFixtures.
 * - Un import de `runBlocking` con alias (`as`) es una violación en cualquier archivo.
 * - Fuera de los archivos permitidos ([ALLOWED_FILES]), cualquier aparición de la palabra `runBlocking` es una
 *   violación; también un archivo con el nombre de uno permitido en otra ruta.
 * - Dentro de cada uno, se fija el texto EXACTO de las líneas que la contienen (su lista en [ALLOWED_FILES], que no
 *   vale para el otro): una línea con la palabra que no esté en la lista, o que la lleve más veces (también si el
 *   mismo texto se repite en otro lugar del archivo), es una violación; una línea de la lista que ya no exista,
 *   también; y el import `kotlinx.coroutines.*` está prohibido.
 *
 * Es conservador a propósito: no analiza el código, así que ninguna forma de escribir la llamada (con tipo, referencia
 * `::runBlocking`, nombre completo, dentro de una plantilla de cadena, tras un literal de carácter, con un import
 * comodín o reescribiendo un comentario) lo burla. Un comentario nuevo que nombre la palabra da un falso positivo y se
 * resuelve a la vista.
 *
 * También se recorren las plantillas de `openapi-templates/` de cada módulo (texto que acaba en el código generado).
 *
 * RESIDUOS que no detecta: (1) la reflexión con el nombre partido (`"run" + "Blocking"`); (2) un envoltorio que
 * reemplace uno de los usos existentes (otra función que llame a `runBlocking` en su lugar, sin cambiar las líneas
 * fijadas) mantiene el conteo. El segundo exige cambiar un archivo permitido, y ese cambio se ve en la revisión.
 */
internal fun runBlockingViolations(files: Map<String, String>): List<String> =
    buildList {
        for ((path, content) in files.toSortedMap()) {
            if (aliasedImport.containsMatchIn(content)) add("$path: import de runBlocking con alias")
            if (buildersMention.containsMatchIn(content)) add("$path: BuildersKt prohibido")
            val pinned = ALLOWED_FILES[path]
            if (pinned != null) {
                addAll(violationsInAllowed(path, content, pinned))
            } else {
                if (ALLOWED_FILES.keys.any { path.substringAfterLast('/') == it.substringAfterLast('/') }) {
                    add("$path: otro archivo con el nombre del permitido")
                }
                if (anyMention.containsMatchIn(content)) add("$path: runBlocking fuera de los archivos permitidos")
            }
        }
    }

private fun violationsInAllowed(
    path: String,
    content: String,
    pinned: Map<String, Int>,
): List<String> =
    buildList {
        if (starImport.containsMatchIn(content)) add("$path: import kotlinx.coroutines.* prohibido")
        val found = mutableMapOf<String, Int>()
        for (line in content.lines().map { it.trim() }) {
            val mentions = anyMention.findAll(line).count()
            if (mentions > 0) found[line] = (found[line] ?: 0) + mentions
        }
        for ((line, mentions) in found) {
            if (mentions > (pinned[line] ?: 0)) add("$path: línea con runBlocking no fijada o repetida: $line")
        }
        for (line in pinned.keys) {
            if (line !in found) add("$path: la línea fijada ya no existe, quítala de su lista fijada: $line")
        }
    }

/**
 * Trinquete de KT-5: `runBlocking` solo vive en `BearerAuthInterceptor.kt` (OkHttp es bloqueante y corre en sus hilos)
 * y en una sola llamada de `PushService.kt` (`onMessageReceived` de FCM, bloqueante por contrato); en los dos, toda
 * espera tiene tope. Un módulo nuevo queda cubierto solo: la tarea de pruebas recibe las carpetas de producción de
 * `src` de todos.
 */
class RunBlockingConfinadoTest {
    private val sample = ALLOWED_PATH

    // La línea base real: las líneas fijadas, tal cual están hoy en el archivo permitido.
    private val baseline = PINNED_LINES.keys.joinToString("\n") + "\n"

    private fun assertEvasionDetected(evasion: String) {
        assertEquals(emptyList<String>(), runBlockingViolations(mapOf(sample to baseline)))
        assertEvasionDetectedIn(baseline + evasion)
    }

    private fun assertEvasionDetectedIn(text: String) {
        val violations = runBlockingViolations(mapOf(sample to text))
        assertTrue("no se detecto", violations.isNotEmpty())
    }

    @Test
    fun `un runBlocking en otro archivo de produccion es una violacion`() {
        val files = mapOf("customer/src/main/kotlin/Otro.kt" to "fun f() = runBlocking { 1 }", sample to baseline)
        assertEquals(
            listOf("customer/src/main/kotlin/Otro.kt: runBlocking fuera de los archivos permitidos"),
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
    fun `el archivo permitido con sus lineas fijadas no es una violacion`() {
        assertEquals(emptyList<String>(), runBlockingViolations(mapOf(sample to baseline)))
    }

    @Test
    fun `un comentario nuevo que nombre la palabra en el archivo permitido es un falso positivo aceptado`() {
        val violations = runBlockingViolations(mapOf(sample to baseline + "// otro runBlocking\n"))
        assertEquals(1, violations.size)
    }

    @Test
    fun `una linea fijada que ya no existe es una violacion, para forzar a bajar la lista`() {
        val without = baseline.lines().drop(1).joinToString("\n")
        val violations = runBlockingViolations(mapOf(sample to without))
        assertEquals(1, violations.size)
        assertTrue(violations.toString(), violations.single().contains("ya no existe"))
    }

    @Test
    fun `repetir el texto exacto de una linea fijada en otro lugar del archivo es una violacion`() {
        val callLine = PINNED_LINES.keys.first { it.startsWith("resolved = runBlocking") }
        assertEvasionDetected(callLine + "\n")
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
    fun `evasion a, un import con comodin en lugar del explicito y una tercera llamada`() {
        val text = baseline.replace("import kotlinx.coroutines.runBlocking", "import kotlinx.coroutines.*")
        assertEvasionDetectedIn(text + "fun c() = runBlocking { 3 }\n")
    }

    @Test
    fun `evasion b, sin el import y con las llamadas calificadas`() {
        val text =
            baseline
                .replace("import kotlinx.coroutines.runBlocking\n", "")
                .replace("= runBlocking {", "= kotlinx.coroutines.runBlocking {")
        assertEvasionDetectedIn(text + "fun c() = kotlinx.coroutines.runBlocking { 3 }\n")
    }

    @Test
    fun `evasion c, un comentario reescrito sin la palabra y una tercera llamada`() {
        val text = baseline.replace("(runBlocking no se entera)", "(esto no se entera)")
        assertEvasionDetectedIn(text + "fun c() = runBlocking { 3 }\n")
    }

    @Test
    fun `otro archivo con el nombre del permitido es una violacion, tenga la ruta que tenga`() {
        val twins = listOf("x/$ALLOWED_PATH", "foo$ALLOWED_PATH", "customer/src/main/kotlin/BearerAuthInterceptor.kt")
        for (twin in twins) {
            val violations = runBlockingViolations(mapOf(ALLOWED_PATH to baseline, twin to baseline))
            assertTrue("$twin: $violations", violations.any { it.startsWith("$twin: otro archivo") })
        }
    }

    @Test
    fun `BuildersKt es una violacion en cualquier archivo`() {
        val java = mapOf("a/src/main/A.java" to "Object o = BuildersKt.runBlocking(null, null);")
        assertTrue(runBlockingViolations(java).any { it.endsWith("BuildersKt prohibido") })
        val kotlin = mapOf("a/src/main/B.kt" to "val c = kotlinx.coroutines.BuildersKt::class")
        assertTrue(runBlockingViolations(kotlin).any { it.endsWith("BuildersKt prohibido") })
    }

    @Test
    fun `una plantilla del generador que nombre runBlocking es una violacion`() {
        val files = mapOf("core/network/openapi-templates/data_class.mustache" to "{{! runBlocking }}")
        assertEquals(1, runBlockingViolations(files).size)
    }

    // La línea base de PushService.kt: sus dos líneas fijadas, tal cual están hoy.
    private val pushBaseline = PUSH_SERVICE_PINNED_LINES.keys.joinToString("\n") + "\n"

    @Test
    fun `PushService con sus dos lineas fijadas no es una violacion`() {
        assertEquals(emptyList<String>(), runBlockingViolations(mapOf(PUSH_SERVICE_PATH to pushBaseline)))
    }

    @Test
    fun `una segunda llamada en PushService es una violacion`() {
        val repeated = runBlockingViolations(mapOf(PUSH_SERVICE_PATH to pushBaseline + "runBlocking {\n"))
        assertEquals(repeated.toString(), 1, repeated.size)
        assertTrue(repeated.toString(), repeated.single().contains("no fijada o repetida"))
        val other = runBlockingViolations(mapOf(PUSH_SERVICE_PATH to pushBaseline + "fun c() = runBlocking { 3 }\n"))
        assertEquals(other.toString(), 1, other.size)
    }

    @Test
    fun `las lineas fijadas de un archivo permitido no valen en el otro`() {
        val callLine = PINNED_LINES.keys.first { it.startsWith("resolved = runBlocking") }
        assertEquals(1, runBlockingViolations(mapOf(PUSH_SERVICE_PATH to pushBaseline + callLine + "\n")).size)
    }

    @Test
    fun `en PushService tambien valen la linea que ya no existe, el alias, el comodin y BuildersKt`() {
        val withoutCall = runBlockingViolations(mapOf(PUSH_SERVICE_PATH to "import kotlinx.coroutines.runBlocking\n"))
        assertTrue(withoutCall.toString(), withoutCall.single().contains("ya no existe"))
        val evasions =
            listOf(
                "import kotlinx.coroutines.runBlocking as rb\n",
                "import kotlinx.coroutines.*\n",
                "val c = kotlinx.coroutines.BuildersKt::class\n",
            )
        for (evasion in evasions) {
            val violations = runBlockingViolations(mapOf(PUSH_SERVICE_PATH to pushBaseline + evasion))
            assertTrue("$evasion: $violations", violations.isNotEmpty())
        }
    }

    @Test
    fun `otro archivo con el nombre de PushService es una violacion, tenga la ruta que tenga`() {
        val twins = listOf("x/$PUSH_SERVICE_PATH", "customer/src/main/kotlin/PushService.kt")
        for (twin in twins) {
            val violations = runBlockingViolations(mapOf(PUSH_SERVICE_PATH to pushBaseline, twin to pushBaseline))
            assertTrue("$twin: $violations", violations.any { it.startsWith("$twin: otro archivo") })
        }
    }

    @Test
    fun `el arbol real cumple la regla`() {
        val androidRoot = File(checkNotNull(System.getProperty("android.root.dir")) { "Falta android.root.dir" })
        val roots =
            checkNotNull(System.getProperty("android.main.sources.dirs")) { "Falta android.main.sources.dirs" }
                .split(File.pathSeparator)
                .filter { it.isNotBlank() }
                .map(::File)
        // Contra el verde vacío: hay al menos los cuatro módulos de hoy (customer, common, network, designsystem).
        assertTrue("solo se recorrieron ${roots.size} carpetas", roots.size >= 4)
        val files =
            roots
                .flatMap { root ->
                    // Las plantillas del generador se leen enteras, sea cual sea su extensión (`.mustache`).
                    val isTemplates = root.name == "openapi-templates"
                    root
                        .walkTopDown()
                        .filter { it.isFile && (isTemplates || it.extension in sourceExtensions) }
                        .toList()
                }.associate { it.relativeTo(androidRoot).invariantSeparatorsPath to it.readText() }
        for (allowed in ALLOWED_FILES.keys) assertTrue("no se encontró $allowed", allowed in files.keys)
        assertTrue("no se recorrió ninguna plantilla openapi-templates", files.keys.any { "/openapi-templates/" in it })
        assertEquals(emptyList<String>(), runBlockingViolations(files))
    }
}
