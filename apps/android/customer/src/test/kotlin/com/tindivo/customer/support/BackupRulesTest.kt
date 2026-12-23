package com.tindivo.customer.support

import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.Serializer
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.w3c.dom.Element
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Nada de lo que la app guarda en `filesDir` viaja en una copia ni a otro aparato: la bolsa, los registros de intentos y
 * las cuentas borradas llevan el uuid de la cuenta. Los nombres salen del código: un archivo nuevo sin excluir falla aquí.
 * Cuenta también el temporal en el que DataStore escribe antes de mover: si el proceso muere a mitad, se queda ahí.
 */
class BackupRulesTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val sources =
        File("src/main/kotlin")
            .walkTopDown()
            .filter { it.extension == "kt" }
            .map { it.readText() }
            .toList()

    private val storedNames: Set<String> =
        sources
            .flatMap { source ->
                Regex("""context\.filesDir, (\w+)\)""").findAll(source).map { use ->
                    val constant = Regex("""const val ${use.groupValues[1]} = "([^"]+)"""").find(source)
                    requireNotNull(constant) { "Sin constante: ${use.value}" }.groupValues[1]
                }
            }.toSet()

    /** Las rutas del dominio `file` que excluye el bloque [tag] de [file]. */
    private fun excluded(
        file: String,
        tag: String,
    ): Set<String> {
        val document = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File("src/main/res/xml/$file"))
        val rules = (document.getElementsByTagName(tag).item(0) as Element).getElementsByTagName("exclude")
        return (0 until rules.length)
            .map { rules.item(it) as Element }
            .filter { it.getAttribute("domain") == "file" }
            .map { it.getAttribute("path") }
            .toSet()
    }

    /** Lo que DataStore tiene en la carpeta mientras escribe [name]: lo dice la librería, no una constante de aquí. */
    private fun filesWhileWriting(name: String): Set<String> {
        val seen = mutableSetOf<String>()
        val serializer =
            object : Serializer<String> {
                override val defaultValue = ""

                override suspend fun readFrom(input: InputStream) = input.readBytes().decodeToString()

                override suspend fun writeTo(
                    t: String,
                    output: OutputStream,
                ) {
                    seen += folder.root.list().orEmpty()
                    output.write(t.toByteArray())
                }
            }
        runTest {
            DataStoreFactory
                .create(serializer, scope = backgroundScope, produceFile = { File(folder.root, name) })
                .updateData { "x" }
        }
        return seen + folder.root.list().orEmpty()
    }

    @Test
    fun `todo lo guardado en filesDir se excluye de la copia y de la transferencia`() {
        assertTrue("$storedNames", "tindivo_cart.json" in storedNames)
        // Cada uso de `filesDir` tiene la forma que esta prueba sabe leer: ninguno se le escapa.
        assertEquals(storedNames.size, sources.sumOf { Regex("""\.filesDir\b""").findAll(it).count() })

        val written = storedNames.flatMap { filesWhileWriting(it) }.toSet()
        assertTrue("$written", "tindivo_cart.json.tmp" in written)

        assertEquals(written, excluded("data_extraction_rules.xml", "cloud-backup"))
        assertEquals(written, excluded("data_extraction_rules.xml", "device-transfer"))
        assertEquals(written, excluded("backup_rules.xml", "full-backup-content"))
    }
}
