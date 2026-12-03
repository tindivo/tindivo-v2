package com.tindivo.customer.feature

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/**
 * Las dos formas textuales que vigila: la lectura con cast `(... as? SessionState.SignedIn)?.userId` y la comparación
 * con smart cast `is SessionState.SignedIn && x.userId == ...` (el prefijo `SessionState.` es opcional y puede haber
 * espacios o saltos de línea entre medias). No ve
 * otras formas (`when (s) { is SignedIn -> ... }`, alias de importación): es un trinquete de forma, no una garantía.
 */
private val manualGuard =
    Regex(
        """as\?\s*(?:SessionState\.)?SignedIn\)\s*\?\.userId""" +
            """|is\s+(?:SessionState\.)?SignedIn\s*&&\s*\w+\.userId\s*[!=]=""",
    )

/** Lo que vive en `session/` define el helper (`signedInAccount`) o es el almacén mismo: no cuenta como guarda a mano. */
private const val SESSION_PACKAGE = "session/"

/**
 * Cuántas veces cada archivo (ruta relativa a `com/tindivo/customer`) lee a mano la cuenta con sesión para comparar
 * (la guarda de «la cuenta no cambió durante la petición»), en vez de pasar por `session/SessionWatch.kt`
 * (`isSignedInAs`, `signedInAccount`, `AccountEpoch`).
 */
internal fun manualGuardsByFile(files: Map<String, String>): Map<String, Int> =
    files
        .filterKeys { !it.startsWith(SESSION_PACKAGE) }
        .mapValues { (_, content) -> manualGuard.findAll(content).count() }
        .filterValues { it > 0 }
        .toSortedMap()

/**
 * Trinquete de la guarda de misma cuenta: las pantallas de la cuenta usan el helper de `session/SessionWatch.kt`. Quedan
 * a mano solo los archivos de abajo; la lista solo puede encoger (baja el número o borra la entrada cuando el archivo
 * migre). Un archivo nuevo con la guarda a mano rompe la prueba.
 */
class GuardaMismaCuentaManualTest {
    /** Fuera del alcance del carril N4 por orden de Jesús (archivos que ese carril no puede tocar). */
    private val prohibidos =
        mapOf(
            "feature/account/AccountViewModel.kt" to 2,
            "feature/checkout/CheckoutViewModel.kt" to 1,
            "feature/orders/PrepayViewModel.kt" to 2,
        )

    /** Pantallas y apoyos que el carril N4 no cubrió (no estaban en su lista): migran en otro carril. */
    private val pendientes =
        mapOf(
            "feature/addresses/AddressFormViewModel.kt" to 1,
            "feature/addresses/AddressListViewModel.kt" to 1,
            "feature/catalog/home/HomeAddressViewModel.kt" to 1,
            // El colector que confirma que la sesión es la cuenta de la ruta: no es una guarda de petición.
            "feature/courier/CourierDetailViewModel.kt" to 1,
            "feature/deleteaccount/DeletedAccountCleanup.kt" to 1,
            "feature/orders/OrderDetailViewModel.kt" to 2,
            "feature/orders/OrdersViewModel.kt" to 1,
            "feature/profile/GoogleNameHint.kt" to 1,
            "feature/signin/SignInViewModel.kt" to 1,
            "feature/terms/TermsGateViewModel.kt" to 1,
            "support/CustomerNameViewModel.kt" to 2,
        )

    private fun sources(): File =
        File(checkNotNull(System.getProperty("customer.sources.dir")) { "Falta customer.sources.dir" })

    @Test
    fun `solo se cuentan las lecturas a mano fuera de session`() {
        val files =
            mapOf(
                "a/A.kt" to "(sessionStore.state.value as? SessionState.SignedIn)?.userId == account",
                "a/B.kt" to "sessionStore.isSignedInAs(account)",
                "session/SessionWatch.kt" to "(state.value as? SessionState.SignedIn)?.userId",
                "a/C.kt" to "(a as? SessionState.SignedIn)?.userId; (b as? SessionState.SignedIn)?.userId",
                "a/D.kt" to "session is SessionState.SignedIn && session.userId == account",
                "a/E.kt" to "(s as? SignedIn)\n    ?.userId; s is SignedIn &&\n s.userId != x",
            )
        assertEquals(mapOf("a/A.kt" to 1, "a/C.kt" to 2, "a/D.kt" to 1, "a/E.kt" to 2), manualGuardsByFile(files))
    }

    @Test
    fun `el arbol real tiene a mano solo las guardas de los prohibidos y las pendientes`() {
        val root = sources()
        val files =
            root
                .walkTopDown()
                .filter { it.isFile && it.extension == "kt" }
                .associate { it.relativeTo(root).invariantSeparatorsPath to it.readText() }
        assertEquals((prohibidos + pendientes).toSortedMap(), manualGuardsByFile(files))
    }
}
