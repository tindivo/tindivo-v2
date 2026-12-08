package com.tindivo.customer.feature.reviews

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.Instant

/** El almacén real de la marca, sobre un archivo de verdad (JVM, sin Android). */
class DataStoreReviewPromptStoreTest {
    @get:Rule
    val folder = TemporaryFolder()

    private lateinit var file: File
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    private val early = Instant.parse("2026-12-01T10:00:00Z")
    private val late = Instant.parse("2026-12-05T10:00:00Z")

    @Before
    fun setUp() {
        file = File(folder.root, "marca.json")
    }

    @After
    fun tearDown() {
        scope.cancel()
    }

    private fun store() =
        DataStoreReviewPromptStore(
            testDataStore(
                serializer = ReviewPromptSerializer,
                corruptionHandler =
                    ReplaceFileCorruptionHandler<ReviewPromptSnapshot>(produceNewData = { ReviewPromptSnapshot() }),
                scope = scope,
                produceFile = { file },
            ),
        )

    @Test
    fun `sin archivo no hay marca`() = runTest { assertNull(store().lastAnswered("a")) }

    @Test
    fun `la marca no retrocede`() =
        runTest {
            val store = store()
            store.markAnswered("a", late)
            store.markAnswered("a", early)

            assertEquals(late, store.lastAnswered("a"))
        }

    @Test
    fun `la marca es de una cuenta y otra no la ve`() =
        runTest {
            val store = store()
            store.markAnswered("a", late)

            assertNull(store.lastAnswered("b"))
            assertEquals(late, store.lastAnswered("a"))
        }

    @Test
    fun `una cuenta nueva reemplaza a la anterior sin heredar su fecha`() =
        runTest {
            val store = store()
            store.markAnswered("a", late)
            store.markAnswered("b", early)

            assertEquals(early, store.lastAnswered("b"))
            assertNull(store.lastAnswered("a"))
        }

    @Test
    fun `forgetAccount borra la de esa cuenta y deja la de otra`() =
        runTest {
            val store = store()
            store.markAnswered("a", late)
            store.forgetAccount("b")
            assertEquals(late, store.lastAnswered("a"))

            store.forgetAccount("a")
            assertNull(store.lastAnswered("a"))
        }

    @Test
    fun `la marca sobrevive a reabrir el almacen`() =
        runTest {
            store().markAnswered("a", late)
            // Un almacen nuevo sobre el mismo archivo seria otro DataStore en el mismo proceso: se prueba leyendo el archivo.
            assertEquals(true, file.readText().contains("2026-12-05T10:00:00Z"))
        }

    @Test
    fun `un archivo corrupto se lee como sin marca y se puede volver a escribir`() =
        runTest {
            file.writeText("esto no es json")
            val store = store()

            assertNull(store.lastAnswered("a"))
            store.markAnswered("a", early)
            assertEquals(early, store.lastAnswered("a"))
        }

    @Test
    fun `un archivo de otra version tambien se lee como sin marca`() =
        runTest {
            file.writeText("{\"version\":99,\"accountId\":\"a\",\"deliveredAt\":\"2026-12-05T10:00:00Z\"}")

            assertNull(store().lastAnswered("a"))
        }
}
