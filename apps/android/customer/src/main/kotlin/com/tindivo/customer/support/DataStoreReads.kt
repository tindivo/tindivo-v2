package com.tindivo.customer.support

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.retryWhen
import java.io.IOException

/**
 * Lo guardado en un DataStore, para quien lo observa (`stateIn`, `launch`, `collect`): su `data` lanza [IOException] a
 * cada colector si el disco no deja leer, y sin capturar cierra la app. Aquí ese fallo, al empezar o después de haber
 * leído, es «no se sabe»: se avisa con [onUnreadable] (que puede emitir cómo se representa), se espera ([GrowingWait]) y se
 * vuelve a leer, así que al volver el disco vuelve el dato. No escribe nada ni inventa un valor. Cualquier otro fallo sigue
 * su camino: no es del disco.
 *
 * Solo para observar. Quien necesita el dato para decidir algo lee una vez y trata el fallo él mismo.
 */
internal fun <T> Flow<T>.retryingReads(onUnreadable: suspend FlowCollector<T>.() -> Unit = {}): Flow<T> {
    val source = this
    return flow {
        val waits = GrowingWait(FIRST_READ_RETRY_MILLIS, MAX_READ_RETRY_MILLIS, READ_RETRY_FACTOR)
        emitAll(
            source
                .onEach { waits.reset() }
                .retryWhen { cause, _ ->
                    if (cause !is IOException) return@retryWhen false
                    onUnreadable()
                    delay(waits.next())
                    true
                },
        )
    }
}

private const val FIRST_READ_RETRY_MILLIS = 1_000L
private const val MAX_READ_RETRY_MILLIS = 60_000L
private const val READ_RETRY_FACTOR = 2
