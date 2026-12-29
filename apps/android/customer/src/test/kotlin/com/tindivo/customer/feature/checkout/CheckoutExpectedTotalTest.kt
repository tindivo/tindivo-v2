package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.PayMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import java.math.BigDecimal

/**
 * C1C-002 (CUS-CHK-030): el pedido solo nace con el total que la persona vio. El servidor de esta prueba compara
 * `expectedTotal` con el total de ese momento, como el real; el precio cambia después de la última cotización, mientras se
 * lee la ubicación.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutExpectedTotalTest : CheckoutHarness() {
    private suspend fun TestScope.ready(cash: CashChoice = CashChoice.Exact): CheckoutViewModel {
        fillCart()
        val vm = viewModel()
        advanceUntilIdle()
        vm.selectPay(PayMethod.Cash)
        vm.selectCash(cash)
        return vm
    }

    private fun field(
        request: RecordedRequest,
        name: String,
    ) = Json
        .parseToJsonElement(bodyOf(request))
        .jsonObject[name]
        ?.jsonPrimitive
        ?.contentOrNull

    private fun orders() = sent("POST", "/customer/orders")

    private fun totals() = orders().map { field(it, "expectedTotal") }

    private fun TestScope.tap(vm: CheckoutViewModel) {
        vm.confirm()
        advanceUntilIdle()
    }

    /** Un rechazo que solo trae su `reason`, sin `detail`. */
    private fun bare(reason: String) =
        """{"type":"about:blank","title":"x","status":422,"code":"validation_error","reason":"$reason"}"""

    /** El precio pasa a [total] entre la cotización de confirmar y el pedido; [rejection] es lo que contesta el servidor. */
    private fun priceMovesBeforeCreating(
        total: String,
        status: Int = 409,
        rejection: String =
            problem(409, "conflict", "El total de tu pedido cambió: ahora es S/ $total.", "total_changed"),
    ) {
        val read = gpsAnswer
        gpsAnswer = { pay -> read(pay).also { quoteTotal = total } }
        handlers["POST /customer/orders"] = { request ->
            if (field(request, "expectedTotal") == quoteTotal) reply(201, CREATED_JSON) else reply(status, rejection)
        }
    }

    private fun assertShows(
        vm: CheckoutViewModel,
        total: String,
        message: CheckoutMessage,
    ) {
        val state = vm.state.value
        assertEquals(CheckoutPhase.Form, state.phase)
        assertFalse(state.sending)
        assertEquals(message, state.message)
        assertEquals(BigDecimal(total), state.quote?.total)
    }

    @Test
    fun `el pedido lleva el total que se enseño, tal como lo mando la cotizacion`() =
        runTest(dispatcher) {
            quoteTotal = "32.50"
            val vm = ready()
            assertEquals(Cta.Ready(BigDecimal("32.50")), vm.state.value.cta)

            tap(vm)

            assertEquals(listOf("32.50"), totals())
        }

    @Test
    fun `el recojo tambien lo lleva`() =
        runTest(dispatcher) {
            val vm = ready()
            vm.setMethod(DeliveryChoice.Pickup)
            advanceUntilIdle()

            tap(vm)

            assertEquals(listOf("25.00"), totals())
        }

    private fun changedTotalAsksAgain(total: String) =
        runTest(dispatcher) {
            val vm = ready()
            priceMovesBeforeCreating(total)

            tap(vm)

            // Se enseña el total nuevo con el aviso de siempre y nada se reenvía solo.
            assertEquals(listOf("30.00"), totals())
            assertShows(vm, total, CheckoutMessage.TotalChanged(BigDecimal(total)))
            assertEquals(Cta.Ready(BigDecimal(total)), vm.state.value.cta)
            assertNotNull(cartStore.current())

            // No quedó ninguna duda: el siguiente toque sale ya, con la misma clave y el total nuevo.
            tap(vm)
            assertEquals(listOf("30.00", total), totals())
            assertEquals(
                1,
                orders()
                    .map { it.headers["Idempotency-Key"] }
                    .distinct()
                    .size,
            )
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
            assertNull(cartStore.current())
        }

    @Test
    fun `si el total subio antes de crear se cotiza otra vez y espera otro toque`() = changedTotalAsksAgain("35.00")

    @Test
    fun `si el total bajo tambien`() = changedTotalAsksAgain("28.00")

    @Test
    fun `si despues del total cambiado no se pudo cotizar, al reintentar sale el aviso con el total nuevo`() =
        runTest(dispatcher) {
            val vm = ready()
            priceMovesBeforeCreating("35.00")
            val quote = handlers.getValue("POST /customer/checkout/quote")
            handlers["POST /customer/checkout/quote"] = {
                if (orders().isEmpty()) quote(it) else reply(500, problem(500, "internal_error", "x"))
            }

            tap(vm)
            assertNull(vm.state.value.quote)
            assertEquals(CheckoutMessage.QuoteFailed, vm.state.value.message)

            handlers["POST /customer/checkout/quote"] = quote
            vm.retryQuote()
            advanceUntilIdle()

            assertShows(vm, "35.00", CheckoutMessage.TotalChanged(BigDecimal("35.00")))
            assertEquals(1, orders().size)

            // El aviso es de ese cambio: tocar el formulario no lo repite.
            vm.selectAddress(ADDRESS_B)
            advanceUntilIdle()
            assertNull(vm.state.value.message)
        }

    @Test
    fun `si el precio nuevo obliga a prepago, cotiza otra vez y propone el prepago sin reenviar`() =
        runTest(dispatcher) {
            val vm = ready()
            priceMovesBeforeCreating("90.00", status = 422, rejection = bare("prepay_required"))
            handlers["POST /customer/checkout/quote"] = {
                reply(200, quoteJson(total = quoteTotal, cashAvailable = quoteTotal == "30.00"))
            }

            tap(vm)

            assertEquals(1, orders().size)
            assertShows(vm, "90.00", CheckoutMessage.PrepayRequired)
            assertEquals(PayMethod.Prepaid, vm.state.value.pay)

            tap(vm)
            assertEquals(listOf("30.00", "90.00"), totals())
            assertEquals("prepaid", field(orders().last(), "paymentIntent"))
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
        }

    @Test
    fun `si con el precio nuevo el billete no alcanza, cotiza otra vez y pide corregirlo sin reenviar`() =
        runTest(dispatcher) {
            val vm = ready(CashChoice.Bill(BigDecimal("50.00")))
            priceMovesBeforeCreating("55.00", status = 422, rejection = bare("cash_amount_invalid"))

            tap(vm)

            assertEquals(1, orders().size)
            assertShows(vm, "55.00", CheckoutMessage.CashAmountInvalid)
            assertEquals(PayMethod.Cash, vm.state.value.pay)
            assertFalse(
                vm.state.value.cta
                    .canConfirm,
            )
        }

    /** La API nueva sin la migración `0316` ignora el campo: el pedido ya nació, con otro total y sin avisar. */
    @Test
    fun `si el pedido nacio con otro total se abre ese pedido, una vez, con el total del servidor`() =
        runTest(dispatcher) {
            val vm = ready()
            handlers["POST /customer/orders"] = {
                reply(201, CREATED_JSON.replace("\"total\":30", "\"total\":35.5"))
            }

            tap(vm)

            assertEquals(CheckoutPhase.Opening, vm.state.value.phase)
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
            assertEquals(0, BigDecimal("35.50").compareTo(vm.state.value.bornWithTotal))
            assertNull(cartStore.current())

            tap(vm)
            assertEquals(1, orders().size)
        }

    @Test
    fun `si nacio con el total confirmado no hay nada que avisar`() =
        runTest(dispatcher) {
            val vm = ready()

            tap(vm)

            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
            assertNull(vm.state.value.bornWithTotal)
        }

    /**
     * Un envío sin respuesta y, [after] milisegundos después, otro toque con el precio ya en S/ 35.00. [found]: lo que dice
     * su clave.
     */
    private suspend fun TestScope.unansweredThenPriceMoves(
        found: LookupResult,
        after: Long = 0,
    ): CheckoutViewModel {
        var now = START
        ledgerClock = { now }
        val vm = ready()
        handlers["POST /customer/orders"] = { reply(500, problem(500, "internal_error", "x")) }
        tap(vm)
        assertEquals(CheckoutPhase.Form, vm.state.value.phase)
        lookup.next = found
        now += after
        quoteTotal = "35.00"
        val sent = orders().size

        tap(vm)

        assertEquals("no se envía nada más", sent, orders().size)
        return vm
    }

    private fun created(life: OrderLife) = LookupResult.Created(AttemptOrder(ORDER_ID, "ABCD2345", life))

    @Test
    fun `sin respuesta y con otro precio, el siguiente toque abre el pedido que ya nacio`() =
        runTest(dispatcher) {
            val vm = unansweredThenPriceMoves(created(OrderLife.Open))

            assertEquals(CheckoutPhase.Opening, vm.state.value.phase)
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
            assertNull(cartStore.current())
        }

    @Test
    fun `sin respuesta y con otro precio, si consta que no nacio enseña el total nuevo y espera otro toque`() =
        runTest(dispatcher) {
            val vm = unansweredThenPriceMoves(LookupResult.NotFound, after = DEFAULT_FLIGHT_WINDOW_MS)

            assertShows(vm, "35.00", CheckoutMessage.TotalChanged(BigDecimal("35.00")))
            assertNotNull(cartStore.current())
        }

    /** «No hay fila» no prueba nada mientras aquel envío pueda seguir en curso, y sin poder preguntar tampoco se sabe. */
    private fun doubtIsNotHidden(found: LookupResult) =
        runTest(dispatcher) {
            val vm = unansweredThenPriceMoves(found)
            assertShows(vm, "35.00", CheckoutMessage.StillProcessing)
            assertNotNull(cartStore.current())

            // Y si al final sí nació, el siguiente toque abre ese: nunca hay dos.
            val sent = orders().size
            lookup.next = created(OrderLife.Open)
            tap(vm)
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
            assertEquals(sent, orders().size)
        }

    @Test
    fun `sin respuesta y con otro precio, si aquel envio puede seguir en curso no se tapa la duda`() =
        doubtIsNotHidden(LookupResult.NotFound)

    @Test
    fun `sin respuesta y con otro precio, si no se pudo preguntar tampoco se tapa la duda`() =
        doubtIsNotHidden(LookupResult.Unknown)

    @Test
    fun `sin respuesta y con otro precio, si aquel pedido ya termino enseña el total nuevo`() =
        runTest(dispatcher) {
            val vm = unansweredThenPriceMoves(created(OrderLife.Closed))

            assertShows(vm, "35.00", CheckoutMessage.TotalChanged(BigDecimal("35.00")))
            assertNotNull(cartStore.current())
        }

    private companion object {
        const val START = 1_000_000_000_000L
    }
}
