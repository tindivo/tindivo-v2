package com.tindivo.customer.feature

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

private val manualReport = Regex("""\breportUpgradeRequired\b""")

/** Quien define o es el helper del 426: no cuenta como aviso a mano. */
private val definers = setOf("config/ConfigService.kt", "error/AppErrorChecks.kt")

/**
 * Archivos (ruta relativa a `com/tindivo/customer`) que avisan un 426 a `ConfigService` a mano: llamada o referencia
 * (`::reportUpgradeRequired`), en vez de `reportIfUpgradeRequired`.
 */
internal fun filesReportingUpgradeByHand(files: Map<String, String>): List<String> =
    files.filter { (path, content) -> path !in definers && manualReport.containsMatchIn(content) }.keys.sorted()

/**
 * Trinquete del 426: el aviso va por `reportIfUpgradeRequired` (paquete `error`). Los que siguen a mano son los de los
 * carriles que aún no se tocan; la lista solo puede encoger (borra la entrada cuando el archivo migre).
 */
class Reporte426ManualTest {
    private val pending =
        listOf(
            "feature/account/AccountViewModel.kt",
            "feature/catalog/business/BusinessViewModel.kt",
            "feature/catalog/home/CatalogHomeViewModel.kt",
            "feature/checkout/CheckoutViewModel.kt",
            "feature/orders/PrepayViewModel.kt",
        )

    @Test
    fun `solo se detecta el aviso a mano`() {
        val files =
            mapOf(
                "a/A.kt" to "configService.reportUpgradeRequired(e.minVersion)",
                "a/B.kt" to "reportIfUpgradeRequired(e)",
            )
        assertEquals(listOf("a/A.kt"), filesReportingUpgradeByHand(files))
    }

    @Test
    fun `una referencia al metodo tambien es un aviso a mano`() {
        val files = mapOf("a/C.kt" to "val report = configService::reportUpgradeRequired")
        assertEquals(listOf("a/C.kt"), filesReportingUpgradeByHand(files))
    }

    @Test
    fun `ConfigService y el helper no cuentan`() {
        val files =
            mapOf(
                "config/ConfigService.kt" to "fun reportUpgradeRequired(m: String?) {}",
                "error/AppErrorChecks.kt" to "reportUpgradeRequired(error.minVersion)",
            )
        assertEquals(emptyList<String>(), filesReportingUpgradeByHand(files))
    }

    @Test
    fun `el arbol real avisa el 426 a mano solo en la lista pendiente`() {
        val root = File(checkNotNull(System.getProperty("customer.sources.dir")) { "Falta customer.sources.dir" })
        val files =
            root
                .walkTopDown()
                .filter { it.isFile && it.extension == "kt" }
                .associate { it.relativeTo(root).invariantSeparatorsPath to it.readText() }
        assertEquals(pending, filesReportingUpgradeByHand(files))
    }
}
