package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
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
            assertEquals(EarlierOrder.Arrived(order), after(network, found = LookupResult.Created(order)).open())

            assertEquals(1, consumed.size)
            assertTrue(store.ledger.attempts.isEmpty())
        }

    /** Sin tocar la bolsa ni el registro. */
    private suspend fun assertLeaves(
        expected: EarlierOrder,
        ledger: OrderAttemptLedger,
        label: String,
        quantity: Int = 1,
    ) {
        val before = store.ledger
        assertEquals(label, expected, ledger.open(quantity))
        assertEquals(label, before, store.ledger)
        assertTrue(label, consumed.isEmpty())
    }

    @Test
    fun `solo consta que no hay duda si su pedido termino, o si no nacio y ya no puede estar en curso`() =
        runTest {
            assertLeaves(EarlierOrder.None, after(network, found = LookupResult.Created(closedOrder)), "terminado")
            assertLeaves(EarlierOrder.None, after(network, found = LookupResult.NotFound), "no nació")
        }

    @Test
    fun `en cualquier otro caso no se sabe`() =
        runTest {
            val lifeless = LookupResult.Created(order.copy(life = OrderLife.Unknown))
            assertLeaves(EarlierOrder.Unknown, after(network, found = lifeless), "estado desconocido")
            assertLeaves(EarlierOrder.Unknown, after(network, found = LookupResult.Unknown), "sin contestar")

            val recent = after(network, found = LookupResult.NotFound)
            now--
            assertLeaves(EarlierOrder.Unknown, recent, "puede seguir en curso")

            val other = after(network, found = LookupResult.Created(order))
            assertLeaves(EarlierOrder.Unknown, other, "el de otra bolsa", quantity = 2)
        }

    @Test
    fun `un rechazo posterior no borra la duda del envio anterior`() =
        runTest {
            val rejected = known(ApiErrorCode.ValidationError, 422)

            val ledger = after(network, rejected, found = LookupResult.Created(order))

            assertEquals(EarlierOrder.Arrived(order), ledger.open())
        }

    @Test
    fun `sin un envio en duda, con el registro perdido o el intento demasiado viejo ni pregunta`() =
        runTest {
            assertLeaves(EarlierOrder.None, ledger(), "sin intentos")
            val rejected = after(known(ApiErrorCode.ValidationError, 422), found = LookupResult.Created(order))
            assertLeaves(EarlierOrder.None, rejected, "rechazado")

            val old = after(network, found = LookupResult.Created(order))
            now += RETENTION + 1
            assertLeaves(EarlierOrder.Unknown, old, "demasiado viejo")

            val lost = after(network, found = LookupResult.Created(order))
            store.ledger = store.ledger.copy(lost = true)
            assertLeaves(EarlierOrder.None, lost, "registro perdido")

            assertEquals(emptyList<UUID>(), lookup.asked)
        }
}
