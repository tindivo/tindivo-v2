package com.tindivo.customer.session

import kotlin.coroutines.cancellation.CancellationException

/**
 * Confirma la aceptación de Términos: cualquier fallo es «no se pudo» (`false`), pero una cancelación se relanza
 * (KT-5): no se convierte en un resultado normal.
 */
suspend fun SessionStore.confirmTermsOrFalse(accountId: String): Boolean =
    try {
        confirmTerms(accountId)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }
