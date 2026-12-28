package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.UUID

/** Antes de enseñar un total cambiado se mira si el envío sin respuesta de esta bolsa ya creó su pedido (C1C-002). */
class OrderAttemptLedgerOpenEarlierTest : LedgerTestBase() {
    private val consumed = mutableListOf<String>()

    /** Un registro limpio con un envío por cada uno de [results], y [found] como respuesta de la consulta desde ahí. */
    private suspend fun after(
        vararg results: ApiResult<String>,
        found: LookupResult,
    ): OrderAttemptLedger {
        store.ledger = Ledger()
        val ledger = ledger()
        val sender = Sender(*results)
        lookup.next = LookupResult.NotFound
        repeat(results.size) {
            ledger.place(A, cart(), {}, sender::send)
            now += WINDOW
        }
        lookup.asked.clear()
        lookup.next = found
        return ledger
    }

    private suspend fun OrderAttemptLedger.open(quantity: Int = 1) =
        openEarlier(A, cart(quantity = quantity)) { consumed += it }

    @Test
    fun `el pedido en curso de esta bolsa se abre, la consume y olvida el intento`() =
        runTest {
            assertEquals(order, after(network, found = LookupResult.Created(order)).open())

            assertEquals(1, consumed.size)
            assertTrue(store.ledger.attempts.isEmpty())
        }

    @Test
    fun `si no consta que siga en curso no cambia nada`() =
        runTest {
            val orders = listOf(closedOrder, order.copy(life = OrderLife.Unknown)).map { LookupResult.Created(it) }
            for (found in orders + LookupResult.NotFound + LookupResult.Unknown) {
                val ledger = after(network, found = found)
                val before = store.ledger

                assertNull(found.toString(), ledger.open())

                assertEquals(before, store.ledger)
            }
            assertTrue(consumed.isEmpty())
        }

    @Test
    fun `si es el de otra bolsa no cambia nada`() =
        runTest {
            val ledger = after(network, found = LookupResult.Created(order))
            val before = store.ledger

            assertNull(ledger.open(quantity = 2))

            assertEquals(before, store.ledger)
            assertTrue(consumed.isEmpty())
        }

    @Test
    fun `un rechazo posterior no borra la duda del envio anterior`() =
        runTest {
            val rejected = known(ApiErrorCode.ValidationError, 422)

            assertEquals(order, after(network, rejected, found = LookupResult.Created(order)).open())
        }

    @Test
    fun `sin un envio en duda, con el registro perdido o el intento demasiado viejo ni pregunta`() =
        runTest {
            assertNull(ledger().open())
            assertNull(after(known(ApiErrorCode.ValidationError, 422), found = LookupResult.Created(order)).open())

            val old = after(network, found = LookupResult.Created(order))
            now += RETENTION + 1
            assertNull(old.open())

            val lost = after(network, found = LookupResult.Created(order))
            store.ledger = store.ledger.copy(lost = true)
            assertNull(lost.open())

            assertEquals(emptyList<UUID>(), lookup.asked)
        }
}
