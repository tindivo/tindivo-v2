package com.tindivo.core.common

import kotlin.coroutines.cancellation.CancellationException

/**
 * Relanza [error] si es una `CancellationException`; si no, no hace nada. Un `catch (e: Exception)` que se traga la
 * cancelación deja una corrutina cancelada trabajando: se llama primero dentro del `catch` (patrón de
 * `SupabaseSessionStore`: `catch (e: CancellationException) { throw e }` antes del `catch` general).
 */
fun rethrowCancellation(error: Throwable) {
    if (error is CancellationException) throw error
}

/**
 * Como `runCatching`, pero la cancelación NO se captura: se relanza. Atrapa `Exception` y no `Throwable`, igual que los
 * `catch (_: Exception)` del código actual: un `Error` (memoria, `StackOverflowError`) sigue su camino.
 */
@Suppress("TooGenericExceptionCaught") // es justo el propósito: capturar Exception salvo la cancelación
inline fun <T> runCatchingCancellable(block: () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Result.failure(e)
    }
