package com.tindivo.customer.session

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** KT-5: una cancelación del llamador se relanza; cualquier otro fallo es «no se pudo confirmar». */
class ConfirmTermsOrFalseTest {
    private val store = FakeSessionStore()

    @Test
    fun `con exito devuelve true`() =
        runTest {
            assertTrue(store.confirmTermsOrFalse("user-1"))
            assertEquals(listOf("user-1"), store.confirmTermsCalls)
        }

    @Test
    fun `con una RuntimeException devuelve false`() =
        runTest {
            store.confirmTermsError = RuntimeException("falla")

            assertFalse(store.confirmTermsOrFalse("user-1"))
        }

    @Test
    fun `si el llamador esta cancelado la cancelacion se propaga`() =
        runTest {
            store.confirmTermsError = CancellationException("cancelada")
            var propagated = false

            launch(start = CoroutineStart.UNDISPATCHED) {
                currentCoroutineContext().job.cancel()
                try {
                    store.confirmTermsOrFalse("user-1")
                } catch (e: CancellationException) {
                    propagated = true
                    throw e
                }
            }.join()

            assertTrue("la cancelación del llamador debe propagarse", propagated)
        }

    @Test
    fun `una CancellationException con el llamador activo cuenta como fallo`() =
        runTest {
            store.confirmTermsError = CancellationException("timeout interno")

            assertFalse(store.confirmTermsOrFalse("user-1"))
        }
}
