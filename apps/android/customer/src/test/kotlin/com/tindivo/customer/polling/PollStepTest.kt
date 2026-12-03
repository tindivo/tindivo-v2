package com.tindivo.customer.polling

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PollStepTest {
    @Test
    fun `repite cada intervalo mientras el paso pida seguir y se detiene al terminar`() =
        runTest {
            var calls = 0
            val emitted = mutableListOf<Int>()
            val job =
                launch {
                    flow {
                        pollWhile(pause = { delay(INTERVAL) }) {
                            calls++
                            PollStep(calls, keepPolling = calls < 3)
                        }
                    }.toList(emitted)
                }
            runCurrent()
            assertEquals(listOf(1), emitted)
            advanceTimeBy(INTERVAL - 1)
            runCurrent()
            assertEquals(listOf(1), emitted)
            advanceTimeBy(1)
            runCurrent()
            assertEquals(listOf(1, 2), emitted)
            advanceTimeBy(INTERVAL)
            runCurrent()
            assertEquals(listOf(1, 2, 3), emitted)
            assertTrue(job.isCompleted)
            assertEquals(3, calls)
        }

    @Test
    fun `un paso sin resultado termina sin emitir ni esperar`() =
        runTest {
            var pauses = 0
            val emitted = mutableListOf<Int>()
            flow<Int> { pollWhile(pause = { pauses++ }) { null } }.toList(emitted)
            assertTrue(emitted.isEmpty())
            assertEquals(0, pauses)
        }

    @Test
    fun `no espera tras el ultimo paso`() =
        runTest {
            var pauses = 0
            flow { pollWhile(pause = { pauses++ }) { PollStep(1, keepPolling = false) } }.toList()
            assertEquals(0, pauses)
        }

    @Test
    fun `cancelar el sondeo lo para y no consulta mas`() =
        runTest {
            var calls = 0
            val job: Job =
                launch {
                    flow {
                        pollWhile(pause = { delay(INTERVAL) }) {
                            calls++
                            PollStep(calls, keepPolling = true)
                        }
                    }.toList()
                }
            runCurrent()
            advanceTimeBy(INTERVAL * 2)
            runCurrent()
            assertEquals(3, calls)
            job.cancel()
            advanceTimeBy(INTERVAL * 5)
            runCurrent()
            assertEquals(3, calls)
            assertTrue(job.isCancelled)
        }

    @Test
    fun `la cancelacion dentro del paso se relanza y no se traga`() =
        runTest {
            var after = false
            val result =
                runCatching {
                    flow<Int> {
                        pollWhile(pause = { after = true }) { throw CancellationException("fuera de pantalla") }
                    }.toList()
                }
            assertTrue(result.exceptionOrNull() is CancellationException)
            assertTrue(!after)
        }

    @Test
    fun `la cancelacion durante la espera se relanza`() =
        runTest {
            var thrown: Throwable? = null
            var calls = 0
            val job =
                launch {
                    try {
                        flow {
                            pollWhile(pause = { delay(INTERVAL) }) {
                                calls++
                                PollStep(1, keepPolling = true)
                            }
                        }.toList()
                    } catch (e: CancellationException) {
                        thrown = e
                        throw e
                    }
                }
            runCurrent()
            assertEquals(1, calls)
            job.cancel()
            runCurrent()
            assertTrue(thrown is CancellationException)
            assertEquals(1, calls)
        }

    private companion object {
        const val INTERVAL = 8_000L
    }
}
