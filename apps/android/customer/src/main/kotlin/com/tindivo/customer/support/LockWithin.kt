package com.tindivo.customer.support

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Pide el candado y lo espera como mucho [millis]. `true`: es de quien llama, que lo suelta. `false`: no lo tomó.
 *
 * Lo dice quien lo tomó, no el resultado de `withTimeoutOrNull`: si el plazo vence justo después de conseguirlo, devuelve
 * `null` igual y el candado quedaría tomado para siempre. Si a quien llama lo cancelan en ese instante, se suelta aquí.
 */
internal suspend fun Mutex.lockWithin(millis: Long): Boolean {
    var locked = false
    try {
        withTimeoutOrNull(millis) {
            lock()
            locked = true
        }
    } catch (e: CancellationException) {
        if (locked) unlock()
        throw e
    }
    return locked
}
