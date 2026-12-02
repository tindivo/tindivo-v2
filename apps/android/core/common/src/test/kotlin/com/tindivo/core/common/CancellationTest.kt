package com.tindivo.core.common

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException

class CancellationTest {
    @Test
    fun `rethrowCancellation relanza la cancelacion`() {
        val cancelled = CancellationException("cancelada")
        try {
            rethrowCancellation(cancelled)
            fail("debía relanzar")
        } catch (e: CancellationException) {
            assertSame(cancelled, e)
        }
    }

    @Test
    fun `rethrowCancellation ignora cualquier otro error`() {
        rethrowCancellation(IOException("red"))
        rethrowCancellation(IllegalStateException())
    }

    @Test
    fun `runCatchingCancellable devuelve el valor`() {
        assertEquals(42, runCatchingCancellable { 42 }.getOrNull())
    }

    @Test
    fun `runCatchingCancellable captura una Exception normal`() {
        val result = runCatchingCancellable { throw IOException("red") }
        assertTrue(result.exceptionOrNull() is IOException)
    }

    @Test
    fun `runCatchingCancellable relanza la cancelacion en vez de capturarla`() {
        val cancelled = CancellationException("cancelada")
        try {
            runCatchingCancellable { throw cancelled }
            fail("debía relanzar")
        } catch (e: CancellationException) {
            assertSame(cancelled, e)
        }
    }

    @Test
    fun `runCatchingCancellable con una lambda que suspende no traga la cancelacion`() =
        runTest {
            var captured: Result<Unit>? = null
            val job =
                launch(start = CoroutineStart.UNDISPATCHED) {
                    captured = runCatchingCancellable { delay(10_000) }
                }
            job.cancel()
            job.join()
            assertTrue(job.isCancelled)
            assertNull("la cancelación no debe quedar capturada como Result", captured)
        }

    @Test
    fun `runCatchingCancellable deja pasar un Error`() {
        try {
            runCatchingCancellable { throw StackOverflowError() }
            fail("un Error no se captura")
        } catch (_: StackOverflowError) {
            // esperado
        }
    }
}
