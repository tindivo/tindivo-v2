package com.tindivo.customer.feature.deleteaccount

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.util.UUID

/**
 * Un borrado de cuenta que se pidió al servidor. [confirmed]: contestó 204, la cuenta ya no existe. Sin confirmar es una
 * DUDA (la respuesta se perdió, o el proceso murió esperándola): la cuenta puede seguir viva, así que nada suyo se toca.
 */
data class DeletionIntent(
    val accountId: String,
    val confirmed: Boolean,
) {
    override fun toString(): String = "DeletionIntent(confirmed=$confirmed)"
}

/**
 * Los borrados pedidos, guardados ANTES de pedirlos: sin esto, un 204 que llega con el disco lleno deja la obligación de
 * limpiar solo en memoria, y muere con el proceso. Todas las operaciones lanzan [IOException] si el disco no deja.
 */
interface DeletionIntents {
    suspend fun read(): List<DeletionIntent>

    /** Anota que se va a pedir el borrado de [accountId]. Devuelve `false` si ya estaba anotado (un intento anterior). */
    suspend fun open(accountId: String): Boolean

    /** El servidor lo borró. */
    suspend fun confirm(accountId: String)

    /** Ya no hace falta: se limpió todo, o la cuenta sigue viva. */
    suspend fun discard(accountId: String)
}

/**
 * [DeletionIntents] en [directory], un archivo diminuto por cuenta: el estado en el primer byte ([ASKED] o [DELETED]), la
 * cuenta y un fin de línea que prueba que se escribió entero.
 *
 * No es un DataStore (KT-9) a propósito: DataStore reescribe el archivo entero en otro nuevo, y con el disco lleno eso
 * falla justo cuando llega el 204. Aquí confirmar es cambiar UN byte en su sitio, sin pedir espacio: el espacio se
 * consiguió antes de pedir el borrado. No guarda preferencias ni secretos, solo la obligación.
 */
class FileDeletionIntents(
    private val directory: File,
    private val io: CoroutineDispatcher,
) : DeletionIntents {
    private val mutex = Mutex()

    override suspend fun read(): List<DeletionIntent> =
        onDisk {
            if (!directory.exists()) return@onDisk emptyList()
            val files = directory.listFiles() ?: throw IOException("No se pudo leer la carpeta de borrados pedidos")
            files.mapNotNull { file ->
                val intent = file.intent()
                // Cortado a mitad de la primera escritura: el borrado no llegó a pedirse.
                if (intent == null) file.delete()
                intent
            }
        }

    override suspend fun open(accountId: String): Boolean =
        onDisk {
            val file = fileOf(accountId)
            if (file.exists() && file.intent()?.accountId == accountId) return@onDisk false
            write(file, ASKED, accountId)
            true
        }

    override suspend fun confirm(accountId: String) =
        onDisk {
            val file = fileOf(accountId)
            if (file.exists() && file.intent()?.accountId == accountId) {
                RandomAccessFile(file, "rw").use {
                    it.write(DELETED.code)
                    it.fd.sync()
                }
            } else {
                write(file, DELETED, accountId)
            }
        }

    override suspend fun discard(accountId: String) =
        onDisk {
            val file = fileOf(accountId)
            if (file.exists() && !file.delete()) throw IOException("No se pudo quitar un borrado pedido")
        }

    private suspend fun <T> onDisk(block: () -> T): T = mutex.withLock { withContext(io) { block() } }

    // Un nombre fijo por cuenta, que no la lleva escrita.
    private fun fileOf(accountId: String) =
        File(directory, UUID.nameUUIDFromBytes(accountId.encodeToByteArray()).toString())

    private fun write(
        file: File,
        state: Char,
        accountId: String,
    ) {
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("No se pudo crear la carpeta")
        FileOutputStream(file).use {
            it.write("$state$accountId$END".encodeToByteArray())
            it.fd.sync()
        }
    }

    private fun File.intent(): DeletionIntent? {
        val text = readText()
        val whole = text.endsWith(END) && (text.first() == ASKED || text.first() == DELETED)
        val accountId = if (whole) text.substring(1).removeSuffix(END) else ""
        return if (accountId.isBlank()) null else DeletionIntent(accountId, confirmed = text.first() == DELETED)
    }

    private companion object {
        const val ASKED = '?'
        const val DELETED = '!'
        const val END = "\n"
    }
}
