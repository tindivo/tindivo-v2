package com.tindivo.customer.support

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Nada de lo que la app guarda en `filesDir` viaja en una copia ni a otro aparato: la bolsa, los registros de intentos y
 * las cuentas borradas llevan el uuid de la cuenta. Los nombres salen del código: un archivo nuevo sin excluir falla aquí.
 */
class BackupRulesTest {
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

    @Test
    fun `todo lo guardado en filesDir se excluye de la copia y de la transferencia`() {
        assertTrue("$storedNames", "tindivo_cart.json" in storedNames)
        // Cada uso de `filesDir` tiene la forma que esta prueba sabe leer: ninguno se le escapa.
        assertEquals(storedNames.size, sources.sumOf { Regex("""\.filesDir\b""").findAll(it).count() })

        assertEquals(storedNames, excluded("data_extraction_rules.xml", "cloud-backup"))
        assertEquals(storedNames, excluded("data_extraction_rules.xml", "device-transfer"))
        assertEquals(storedNames, excluded("backup_rules.xml", "full-backup-content"))
    }
}
