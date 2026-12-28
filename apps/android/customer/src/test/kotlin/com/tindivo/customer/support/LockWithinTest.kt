package com.tindivo.customer.support

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pedir un candado con plazo: pase lo que pase, o lo tiene quien lo pidió y lo sabe, o está libre. */
class LockWithinTest {
    /** Consigue el candado y, antes de que quien lo pidió lo sepa, corre [justAfter]. */
    private class SlowToTell(
        private val real: Mutex = Mutex(),
        private val justAfter: () -> Unit,
    ) : Mutex by real {
        override suspend fun lock(owner: Any?) {
            // Como quien espera en la cola: sin haberse suspendido, `withTimeoutOrNull` sí respeta el resultado.
            yield()
            real.lock(owner)
            justAfter()
        }
    }

    @Test
    fun `si el plazo vence justo al conseguirlo, quien lo pidio lo tiene y lo puede soltar`() =
        runBlocking(Dispatchers.Default) {
            val mutex = SlowToTell { Thread.sleep(PAST_MILLIS) }

            val locked = mutex.lockWithin(LIMIT_MILLIS)

            assertTrue(mutex.isLocked)
            assertTrue("quedó tomado y nadie lo sabe", locked)
            mutex.unlock()
        }

    @Test
    fun `si cancelan a quien lo pide justo al conseguirlo, queda libre`() =
        runBlocking(Dispatchers.Default) {
            lateinit var caller: Job
            val mutex = SlowToTell { caller.cancel() }
            var told = false
            caller =
                async(start = CoroutineStart.LAZY) {
                    mutex.lockWithin(PAST_MILLIS)
                    told = true
                }
            caller.join()

            assertFalse(told)
            assertFalse("quedó tomado y nadie lo suelta", mutex.isLocked)
        }

    @Test
    fun `ocupado hasta que vence el plazo, no lo toma ni lo suelta`() =
        runTest {
            val mutex = Mutex(locked = true)

            assertFalse(mutex.lockWithin(LIMIT_MILLIS))
            assertTrue(mutex.isLocked)

            mutex.unlock()
            assertTrue(mutex.lockWithin(LIMIT_MILLIS))
        }

    private companion object {
        const val LIMIT_MILLIS = 50L
        const val PAST_MILLIS = 400L
    }
}
