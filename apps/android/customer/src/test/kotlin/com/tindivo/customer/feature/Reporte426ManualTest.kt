package com.tindivo.customer.feature

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/** Archivos que aún avisan un 426 a `ConfigService` a mano (`reportUpgradeRequired(`), en vez de `reportIfUpgradeRequired`. */
internal fun filesReportingUpgradeByHand(files: Map<String, String>): List<String> =
    files.filter { (_, content) -> "reportUpgradeRequired(" in content }.keys.sorted()

/**
 * Trinquete del 426: el aviso va por `reportIfUpgradeRequired` (paquete `error`). Los que siguen a mano son los de los
 * carriles que aún no se tocan; la lista solo puede encoger (borra la entrada cuando el archivo migre).
 */
class Reporte426ManualTest {
    private val pending =
        listOf(
            "account/AccountViewModel.kt",
            "catalog/business/BusinessViewModel.kt",
            "catalog/home/CatalogHomeViewModel.kt",
            "checkout/CheckoutViewModel.kt",
            "orders/PrepayViewModel.kt",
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
    fun `el arbol real avisa el 426 a mano solo en la lista pendiente`() {
        val root = File(checkNotNull(System.getProperty("feature.sources.dir")) { "Falta feature.sources.dir" })
        val files =
            root
                .walkTopDown()
                .filter { it.isFile && it.extension == "kt" }
                .associate { it.relativeTo(root).invariantSeparatorsPath to it.readText() }
        assertEquals(pending, filesReportingUpgradeByHand(files))
    }
}
