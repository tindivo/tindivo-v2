package com.tindivo.customer.feature.deleteaccount

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

/** Los borrados pedidos en archivos de verdad: cada «reinicio» es otro objeto sobre la misma carpeta (C3-R1-2). */
class FileDeletionIntentsTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val directory by lazy { File(folder.root, "borrados") }

    private fun reopened() = FileDeletionIntents(directory, Dispatchers.Unconfined)

    @Test
    fun `anotar, confirmar y quitar sobreviven a un reinicio, cada cuenta por su lado`() =
        runTest {
            assertEquals(emptyList<DeletionIntent>(), reopened().read())
            assertTrue(reopened().open(A))
            assertFalse("Ya estaba anotado", reopened().open(A))
            assertTrue(reopened().open(B))
            assertEquals(setOf(DeletionIntent(A, false), DeletionIntent(B, false)), reopened().read().toSet())

            reopened().confirm(A)
            assertEquals(setOf(DeletionIntent(A, true), DeletionIntent(B, false)), reopened().read().toSet())

            reopened().discard(A)
            reopened().discard(A)
            assertEquals(listOf(DeletionIntent(B, false)), reopened().read())
        }

    @Test
    fun `confirmar no pide espacio nuevo - es el mismo archivo con el mismo tamano`() =
        runTest {
            reopened().open(A)
            val before = directory.listFiles().orEmpty().map { it.name to it.length() }

            reopened().confirm(A)

            assertEquals(before, directory.listFiles().orEmpty().map { it.name to it.length() })
        }

    @Test
    fun `confirmar una cuenta sin nota la deja confirmada`() =
        runTest {
            reopened().confirm(A)
            assertEquals(listOf(DeletionIntent(A, true)), reopened().read())
        }

    @Test
    fun `una nota cortada a medias no cuenta, porque el borrado no llego a pedirse`() =
        runTest {
            reopened().open(A)
            directory
                .listFiles()
                .orEmpty()
                .single()
                .writeText("?${A.take(4)}")

            assertEquals(emptyList<DeletionIntent>(), reopened().read())
            assertTrue(reopened().open(A))
        }

    @Test
    fun `si no se puede escribir lanza, y el nombre del archivo y el texto no llevan la cuenta`() =
        runTest {
            directory.writeText("no es una carpeta")
            val failure =
                try {
                    reopened().open(A)
                    null
                } catch (e: IOException) {
                    e
                }
            assertNotNull(failure)

            directory.delete()
            reopened().open(A)
            assertFalse(
                directory
                    .listFiles()
                    .orEmpty()
                    .single()
                    .name
                    .contains(A),
            )
            assertFalse(
                reopened()
                    .read()
                    .single()
                    .toString()
                    .contains(A),
            )
        }

    private companion object {
        const val A = "11111111-1111-1111-1111-111111111111"
        const val B = "22222222-2222-2222-2222-222222222222"
    }
}
