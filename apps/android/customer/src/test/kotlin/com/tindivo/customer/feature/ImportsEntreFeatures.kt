package com.tindivo.customer.feature

private const val FEATURE_PACKAGE = "com.tindivo.customer.feature."

/**
 * Importes de una feature desde otra. [files] va de la ruta relativa a `feature/` (`cart/CartScreen.kt`) a su
 * contenido. Un archivo suelto en `feature/` o un símbolo suelto (`feature.SheetClose`) cuentan como compartidos y no
 * son cruces: solo lo es un primer segmento que sea una carpeta de feature del árbol recibido. Cada entrada sale
 * como `origen -> import`, sin duplicados y ordenada.
 */
internal fun crossFeatureImports(files: Map<String, String>): List<String> {
    val features =
        files.keys
            .filter { '/' in it }
            .map { it.substringBefore('/') }
            .toSet()
    return files
        .flatMap { (path, content) ->
            val origin = path.substringBefore('/', missingDelimiterValue = "")
            if (origin.isEmpty()) {
                emptyList()
            } else {
                content
                    .lineSequence()
                    .map { it.trim() }
                    .filter { it.startsWith("import $FEATURE_PACKAGE") }
                    .map { it.removePrefix("import $FEATURE_PACKAGE").substringBefore(" as ").trim() }
                    .filter { target ->
                        val feature = target.substringBefore('.', missingDelimiterValue = "")
                        feature in features && feature != origin
                    }.map { "$path -> $it" }
                    .toList()
            }
        }.distinct()
        .sorted()
}

/** Líneas de la lista congelada: sin vacías ni comentarios (`#`). */
internal fun parseFrozen(text: String): List<String> =
    text.lines().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }

internal data class RatchetResult(
    val added: List<String>,
    val stale: List<String>,
) {
    val ok: Boolean get() = added.isEmpty() && stale.isEmpty()

    fun message(listName: String): String =
        buildString {
            if (added.isNotEmpty()) {
                appendLine(
                    "Imports entre features NUEVOS (una feature no importa de otra; sube lo común a un módulo compartido):",
                )
                added.forEach { appendLine("  + $it") }
            }
            if (stale.isNotEmpty()) {
                appendLine("Entradas de $listName que ya no existen (bórralas: la lista solo puede encoger):")
                stale.forEach { appendLine("  - $it") }
            }
        }
}

internal fun ratchet(
    actual: List<String>,
    frozen: List<String>,
): RatchetResult =
    RatchetResult(
        added = (actual.toSet() - frozen.toSet()).sorted(),
        stale = (frozen.toSet() - actual.toSet()).sorted(),
    )
