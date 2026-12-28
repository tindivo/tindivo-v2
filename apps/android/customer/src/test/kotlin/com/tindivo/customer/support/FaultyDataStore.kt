package com.tindivo.customer.support

import androidx.datastore.core.DataStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException

/**
 * Un DataStore en memoria al que la prueba le rompe el disco. Como el real: un colector que ya leyó recibe la
 * [IOException] a mitad, volver a colectar vuelve a leer, y escribir lo que no cambia nada no toca el disco.
 */
internal class FaultyDataStore<T>(
    initial: T,
) : DataStore<T> {
    /** Lo que hay «en disco»: sobrevive a un reinicio (otro almacén sobre este mismo objeto). */
    val disk = MutableStateFlow(initial)
    private val readable = MutableStateFlow(true)
    private val writing = Mutex()

    var failReads: Boolean
        get() = !readable.value
        set(value) {
            readable.value = !value
        }

    var failWrites = false

    /** Las próximas escrituras que fallan (una a una); después vuelve a escribir. */
    var failNextWrites = 0

    /** Si está, las escrituras esperan aquí antes de llegar al disco. */
    var holdWrites: CompletableDeferred<Unit>? = null

    /** Las escrituras que llegaron al disco. */
    var writes = 0
        private set

    override val data: Flow<T> =
        combine(disk, readable) { value, ok -> if (ok) value else throw IOException("no se pudo leer") }

    override suspend fun updateData(transform: suspend (t: T) -> T): T =
        writing.withLock {
            // DataStore lee antes de escribir: sin leer, tampoco escribe.
            if (failReads) throw IOException("no se pudo leer")
            val next = transform(disk.value)
            if (next == disk.value) return@withLock next
            if (failWrites) throw IOException("disco lleno")
            if (failNextWrites > 0) {
                failNextWrites--
                throw IOException("disco lleno")
            }
            holdWrites?.await()
            writes++
            disk.value = next
            next
        }
}
