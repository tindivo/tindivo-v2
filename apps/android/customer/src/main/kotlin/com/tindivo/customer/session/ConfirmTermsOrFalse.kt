package com.tindivo.customer.session

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlin.coroutines.cancellation.CancellationException

/**
 * Confirma la aceptación de Términos: cualquier fallo es «no se pudo» (`false`). Una cancelación se relanza solo si
 * es del llamador (KT-5); una `CancellationException` con el llamador activo (p. ej. un `withTimeout` interno) es un
 * fallo más.
 */
suspend fun SessionStore.confirmTermsOrFalse(accountId: String): Boolean =
    try {
        confirmTerms(accountId)
    } catch (_: CancellationException) {
        currentCoroutineContext().ensureActive()
        false
    } catch (_: Exception) {
        false
    }
