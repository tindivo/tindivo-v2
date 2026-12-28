package com.tindivo.customer.session

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import java.io.IOException

/** El disco no respondió y la persona cerró la sesión: lo que se estaba guardando no se guardó. */
internal class SessionWriteStalledException : IOException("la escritura del archivo de sesión no responde")

/**
 * Una escritura del archivo de la sesión, en un hilo propio. Quien la pidió la espera sin plazo; solo quien quiere CERRAR
 * esa sesión puede cortarla ([cut]) si el disco no responde (C3-E-R1-02).
 *
 * Cortada, quien la pidió falla enseguida con [SessionWriteStalledException] y suelta el candado, y la escritura ya no
 * vale: si despierta antes de tocar el archivo no lo toca, y si despierta después, lo deshace ella misma antes de terminar
 * ([job]). Mientras [job] siga vivo no se escribe otra ni se puede entrar.
 */
internal class SessionWrite {
    @Volatile
    var wanted = true
        private set
    val stalled = CompletableDeferred<Unit>()

    /** Termina con el fallo de la escritura, o `null` si se escribió. */
    lateinit var job: Deferred<Throwable?>

    fun cut() {
        wanted = false
        stalled.complete(Unit)
    }
}

/** Escribe [file] de forma que quien cierra la sesión pueda dejar atrás una escritura parada. Una a la vez. */
internal class SessionWriter(
    private val file: SessionFile,
    io: CoroutineDispatcher,
) {
    // Propio, no el de quien llama: una escritura cortada termina de deshacerse aunque esa pantalla ya no exista.
    private val scope = CoroutineScope(SupervisorJob() + io)

    @Volatile
    private var last: SessionWrite? = null

    /** La escritura que está en curso y aún vale. */
    val inFlight: SessionWrite? get() = last?.takeIf { it.wanted && it.job.isActive }

    /** Sin nadie que la corte se espera hasta el final, también si se cancela quien llamó, como con `withContext`. */
    suspend fun write(text: String) {
        // Una cortada sigue viva: otra a la vez pisaría su archivo temporal.
        if (last?.let { !it.wanted && it.job.isActive } == true) throw SessionWriteStalledException()
        val write = SessionWrite()
        write.job = scope.async { writeOrUndo(text, write) }
        last = write
        val failure =
            withContext(NonCancellable) {
                select {
                    write.job.onAwait { it }
                    write.stalled.onAwait { SessionWriteStalledException() }
                }
            }
        currentCoroutineContext().ensureActive()
        if (failure != null) throw failure
    }

    // Devuelve el fallo en vez de lanzarlo: quien la espera lo relanza, y si ya nadie la espera no hay a quién avisar.
    private fun writeOrUndo(
        text: String,
        write: SessionWrite,
    ): Throwable? {
        val failure = runCatching { file.write(text) { write.wanted } }.exceptionOrNull()
        if (!write.wanted) undo()
        return failure
    }

    // La sesión se cerró mientras esto se escribía: no puede quedar nada que un reinicio restaure.
    private fun undo() {
        try {
            file.delete()
        } catch (_: IOException) {
            try {
                file.markClosePending()
            } catch (_: IOException) {
                // Ni borrar (que también destruye la clave) ni anotar: el límite declarado en `SupabaseSessionStore.drop`.
            }
        }
    }
}
