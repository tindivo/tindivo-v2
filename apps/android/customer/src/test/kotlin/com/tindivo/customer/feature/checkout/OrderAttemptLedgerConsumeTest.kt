package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.customer.feature.cart.Cart
import com.tindivo.customer.feature.cart.fingerprint
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException

/**
 * Cuando se sabe que el pedido existe, el libro consume la bolsa ([OrderAttemptLedger.place]`.onCreated`) ANTES de
 * olvidar el intento, y con la huella de la bolsa de ESE intento.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class OrderAttemptLedgerConsumeTest : LedgerTestBase() {
    /** Apunta con qué huella corrió `onCreated` y si el intento seguía guardado en ese instante. */
    private inner class Consumer(
        private val failWith: IOException? = null,
    ) {
        val fingerprints = mutableListOf<String>()
        val attemptStillStored = mutableListOf<Boolean>()

        suspend fun onCreated(fingerprint: String) {
            fingerprints += fingerprint
            attemptStillStored += (store.ledger.attempts[A] != null)
            if (failWith != null) throw failWith
        }
    }

    @Test
    fun `un 201 consume la bolsa con su huella antes de olvidar el intento`() =
        runTest {
            val consumer = Consumer()

            val result = ledger().place(A, cart(), consumer::onCreated, Sender(ok)::send)

            assertEquals(PlaceResult.Created("ok"), result)
            assertEquals(listOf(cart().fingerprint()), consumer.fingerprints)
            assertEquals(listOf(true), consumer.attemptStillStored)
            assertNull(storedKey(A))
        }

    /** El proceso muere con el envío en vuelo: el intento queda [AttemptPhase.InFlight] y nadie anota el resultado. */
    private suspend fun dieSending(cart: Cart) {
        try {
            ledger().place<String>(A, cart, {}) { throw CancellationException("proceso muerto") }
        } catch (expected: CancellationException) {
            assertEquals(AttemptPhase.InFlight, store.ledger.attempts[A]?.phase)
        }
    }

    // --- A-1 -----------------------------------------------------------------------------------------------------

    @Test
    fun `A-1 si el pedido de ayer ya se cerro, hoy se crea otro con clave nueva y no se vacia la bolsa por el viejo`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(network)::send)
            now += DAY
            lookup.next = LookupResult.Created(closedOrder)
            val consumer = Consumer()
            val sender = Sender(ok)
            var consumedBeforeSending = true

            val result =
                ledger().place(A, cart("x"), consumer::onCreated) {
                    consumedBeforeSending = consumer.fingerprints.isNotEmpty()
                    sender.send(it)
                }

            assertEquals(PlaceResult.Created("ok"), result)
            assertFalse("El pedido viejo no vacía la bolsa", consumedBeforeSending)
            assertEquals(listOf(key(2)), sender.keys)
            assertEquals("La vacía el pedido nuevo", listOf(cart("x").fingerprint()), consumer.fingerprints)
            assertNull(storedKey(A))
        }

    @Test
    fun `A-1 lo mismo si el proceso murio enviando y hoy la bolsa es otra`() =
        runTest {
            dieSending(cart("x"))
            now += DAY
            lookup.next = LookupResult.Created(closedOrder)
            val sender = Sender(network)

            ledger().place(A, cart("y"), {}, sender::send)

            assertEquals(listOf(key(2)), sender.keys)
            assertEquals("Lo que queda guardado es solo el envío nuevo", key(2).toString(), storedKey(A))
        }

    @Test
    fun `A-1 si el pedido sigue vivo y la bolsa es la misma, lo abre como siempre`() =
        runTest {
            dieSending(cart("x"))
            now += DAY
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()

            val result = ledger().place(A, cart("x"), consumer::onCreated, Sender()::send)

            assertEquals(PlaceResult.AlreadyCreated(order), result)
            assertEquals(listOf(cart("x").fingerprint()), consumer.fingerprints)
            assertEquals(listOf(true), consumer.attemptStillStored)
            assertNull(storedKey(A))
        }

    @Test
    fun `A-1 si el pedido sigue vivo pero la bolsa es otra, no la vacia ni envia, y tras revisar deja pedir`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(network)::send)
            now += DAY
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()
            val sender = Sender(ok)

            repeat(2) {
                val result = ledger().place(A, cart("y"), consumer::onCreated, sender::send)
                assertEquals(PlaceResult.EarlierOrderArrived, result)
            }
            assertTrue(consumer.fingerprints.isEmpty())
            assertTrue(sender.keys.isEmpty())
            assertEquals(key(1).toString(), storedKey(A))

            ledger().acknowledgeReconciled(A)
            assertEquals(PlaceResult.Created("ok"), ledger().place(A, cart("y"), consumer::onCreated, sender::send))
            assertEquals(listOf(key(2)), sender.keys)
        }

    @Test
    fun `A-1 si no consta como esta el pedido, ni se abre ni se vacia la bolsa ni se crea otro`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(network)::send)
            now += DAY
            lookup.next = LookupResult.Created(order.copy(life = OrderLife.Unknown))
            val consumer = Consumer()

            val result = ledger().place(A, cart("x"), consumer::onCreated, Sender()::send)

            assertEquals(PlaceResult.NeedsReconciliation, result)
            assertTrue(consumer.fingerprints.isEmpty())
            assertEquals(key(1).toString(), storedKey(A))
        }

    // --- A-2 -----------------------------------------------------------------------------------------------------

    @Test
    fun `A-2 un conflicto por el envio de la bolsa anterior no vacia la bolsa de ahora`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(network)::send)
            now += SEVEN_MINUTES
            lookup.first += LookupResult.NotFound
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()
            val sender = Sender(known(ApiErrorCode.IdempotencyConflict, 409))

            val result = ledger().place(A, cart("y"), consumer::onCreated, sender::send)

            assertFalse("El pedido es de x: la bolsa y se queda", cart("y").fingerprint() in consumer.fingerprints)
            assertEquals(PlaceResult.EarlierOrderArrived, result)
            assertEquals(1, sender.keys.size)
        }

    @Test
    fun `A-2 si el proceso muere enviando la bolsa de ahora, tampoco se sabe de cual es el pedido y no se vacia`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(network)::send)
            now += SEVEN_MINUTES
            lookup.next = LookupResult.NotFound
            dieSending(cart("y"))
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()

            val result = ledger().place(A, cart("y"), consumer::onCreated, Sender()::send)

            assertTrue(consumer.fingerprints.isEmpty())
            assertEquals(PlaceResult.EarlierOrderArrived, result)
        }

    @Test
    fun `A-2 si la consulta tras el conflicto falla, el siguiente intento tampoco vacia la bolsa de ahora`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(network)::send)
            now += SEVEN_MINUTES
            lookup.first += LookupResult.NotFound
            lookup.next = LookupResult.Unknown
            ledger().place(A, cart("y"), {}, Sender(known(ApiErrorCode.IdempotencyConflict, 409))::send)
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()

            val result = ledger().place(A, cart("y"), consumer::onCreated, Sender()::send)

            assertTrue(consumer.fingerprints.isEmpty())
            assertEquals(PlaceResult.EarlierOrderArrived, result)
        }

    @Test
    fun `A-2 si la otra bolsa fue la rechazada, al volver a la que creo el pedido se abre`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(network)::send)
            now += SEVEN_MINUTES
            lookup.next = LookupResult.NotFound
            ledger().place(A, cart("y"), {}, Sender(known(ApiErrorCode.ValidationError, 422))::send)
            lookup.next = LookupResult.Created(order)

            assertEquals(PlaceResult.EarlierOrderArrived, ledger().place(A, cart("y"), {}, Sender()::send))
            val consumer = Consumer()
            val result = ledger().place(A, cart("x"), consumer::onCreated, Sender()::send)

            assertEquals(PlaceResult.AlreadyCreated(order), result)
            assertEquals(listOf(cart("x").fingerprint()), consumer.fingerprints)
        }

    @Test
    fun `A-2 un envio anterior que el servidor rechazo no creo nada, asi que el pedido es de la bolsa de ahora`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(known(ApiErrorCode.ValidationError, 422))::send)
            lookup.next = LookupResult.NotFound
            ledger().place(A, cart("y"), {}, Sender(network)::send)
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()

            val result = ledger().place(A, cart("y"), consumer::onCreated, Sender()::send)

            assertEquals(PlaceResult.AlreadyCreated(order), result)
            assertEquals(listOf(cart("y").fingerprint()), consumer.fingerprints)
        }

    /** Un rechazo que llegó tras un reenvío automático: la primera copia pudo seguir en curso y crear el pedido. */
    private val refusedAfterResend = known(ApiErrorCode.ValidationError, 422).copy(afterResend = true)

    @Test
    fun `A-2 si x se rechazo tras un reenvio y despues si se creo, el conflicto de y no vacia la bolsa de ahora`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(refusedAfterResend)::send)
            lookup.first += LookupResult.NotFound
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()
            val sender = Sender(known(ApiErrorCode.IdempotencyConflict, 409))

            val result = ledger().place(A, cart("y"), consumer::onCreated, sender::send)

            assertEquals("Nadie espera: el siguiente toque se envía ya", listOf(key(1)), sender.keys)
            assertEquals(PlaceResult.EarlierOrderArrived, result)
            assertTrue(consumer.fingerprints.isEmpty())
        }

    @Test
    fun `A-2 si x se rechazo tras un reenvio, un corte de y tampoco dice de cual es el pedido`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(refusedAfterResend)::send)
            lookup.next = LookupResult.NotFound
            ledger().place(A, cart("y"), {}, Sender(network)::send)
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()

            val result = ledger().place(A, cart("y"), consumer::onCreated, Sender()::send)

            assertEquals(PlaceResult.EarlierOrderArrived, result)
            assertTrue(consumer.fingerprints.isEmpty())
        }

    @Test
    fun `A-2 si x se rechazo tras un reenvio y despues si se creo, con la misma bolsa se abre`() =
        runTest {
            ledger().place(A, cart("x"), {}, Sender(refusedAfterResend)::send)
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()

            val result = ledger().place(A, cart("x"), consumer::onCreated, Sender()::send)

            assertEquals(PlaceResult.AlreadyCreated(order), result)
            assertEquals(listOf(cart("x").fingerprint()), consumer.fingerprints)
        }

    @Test
    fun `un idempotency_conflict con created consume con la huella del intento antes de olvidar`() =
        runTest {
            lookup.next = LookupResult.Created(order)
            val consumer = Consumer()
            val sender = Sender(known(ApiErrorCode.IdempotencyConflict, 409))

            val result = ledger().place(A, cart(), consumer::onCreated, sender::send)

            assertEquals(PlaceResult.AlreadyCreated(order), result)
            assertEquals(listOf(cart().fingerprint()), consumer.fingerprints)
            assertEquals(listOf(true), consumer.attemptStillStored)
            assertNull(storedKey(A))
        }

    @Test
    fun `un rechazo o un error de red no consumen la bolsa`() =
        runTest {
            val consumer = Consumer()

            ledger().place(A, cart(), consumer::onCreated, Sender(network)::send)
            ledger().place(A, cart(), consumer::onCreated, Sender(known(ApiErrorCode.ValidationError, 422))::send)

            assertTrue(consumer.fingerprints.isEmpty())
        }

    @Test
    fun `si onCreated falla con IOException el intento sigue y el siguiente place consulta, reintenta y olvida`() =
        runTest {
            val l = ledger()
            val failing = Consumer(IOException("disco lleno"))
            val first = Sender(ok)

            try {
                l.place(A, cart(), failing::onCreated, first::send)
                fail("la excepción debía salir de place")
            } catch (expected: IOException) {
                assertEquals("disco lleno", expected.message)
            }

            assertNotNull("el intento tiene que seguir guardado", storedKey(A))
            assertEquals(1, first.keys.size)

            lookup.next = LookupResult.Created(order)
            val retry = Consumer()
            val second = Sender()
            val result = l.place(A, cart(), retry::onCreated, second::send)

            assertEquals(PlaceResult.AlreadyCreated(order), result)
            assertEquals(listOf(key(1)), lookup.asked)
            assertEquals(listOf(cart().fingerprint()), retry.fingerprints)
            assertEquals(listOf(true), retry.attemptStillStored)
            assertTrue("no hay segundo envío", second.keys.isEmpty())
            assertNull(storedKey(A))
        }

    @Test
    fun `si onCreated falla tras una consulta created el intento tambien sigue`() =
        runTest {
            ledger().place(A, cart(), {}, Sender(network)::send)
            lookup.next = LookupResult.Created(order)
            val failing = Consumer(IOException("disco lleno"))

            try {
                ledger().place(A, cart(), failing::onCreated, Sender()::send)
                fail("la excepción debía salir de place")
            } catch (expected: IOException) {
                assertEquals("disco lleno", expected.message)
            }

            assertNotNull(storedKey(A))
            val retry = Consumer()
            assertEquals(PlaceResult.AlreadyCreated(order), ledger().place(A, cart(), retry::onCreated, Sender()::send))
            assertEquals(1, retry.fingerprints.size)
            assertNull(storedKey(A))
        }

    private companion object {
        const val DAY = 86_400_000L
        const val SEVEN_MINUTES = 7 * 60_000L
    }
}
