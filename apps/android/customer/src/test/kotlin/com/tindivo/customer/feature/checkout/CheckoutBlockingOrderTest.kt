package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.PayMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * C1D-004 (CUS-CHK-019, CA-CHK-11): desde el bloqueo por pago se abre el pedido que bloquea. El 409 solo trae su
 * `blockingShortId`; el detalle se abre con el `id`, así que se busca en los pedidos de la cuenta.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutBlockingOrderTest : CheckoutHarness() {
    private val blocked =
        """{"type":"about:blank","title":"x","status":409,"code":"conflict","reason":"payment_blocked",""" +
            """"blockingShortId":"$SHORT_ID","detail":"No puedes hacer un pedido nuevo."}"""

    private suspend fun TestScope.blockedByPayment(answer: String = blocked): CheckoutViewModel {
        handlers["POST /customer/orders"] = { reply(409, answer) }
        fillCart()
        val vm = viewModel()
        advanceUntilIdle()
        vm.selectPay(PayMethod.Prepaid)
        vm.confirm()
        advanceUntilIdle()
        assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)
        assertEquals(SHORT_ID, vm.state.value.blockedShortId)
        requests.clear()
        return vm
    }

    private fun page(
        shortId: String,
        id: String,
        next: String? = null,
    ) = requireNotNull(ordersJson("prepaid"))
        .replace("99999999-9999-4999-8999-999999999998", id)
        .replace("ABCD2345", shortId)
        .replace("\"nextCursor\":null", "\"nextCursor\":${next?.let { "\"$it\"" }}")

    @Test
    fun `encuentra el pedido que bloquea aunque no este en la primera pagina`() =
        runTest(dispatcher) {
            val vm = blockedByPayment()
            handlers["GET /customer/orders"] = { request ->
                when (request.url.queryParameter("cursor")) {
                    null -> reply(200, page("ZZZZ2222", OTHER_ID, next = "c2"))
                    else -> reply(200, page(SHORT_ID, BLOCKING_ID))
                }
            }

            vm.findBlockingOrder()
            assertEquals(BlockingOrder.Searching, vm.state.value.blockingOrder)
            advanceUntilIdle()

            assertEquals(BlockingOrder.Found(BLOCKING_ID), vm.state.value.blockingOrder)
            assertEquals(2, sent("GET", "/customer/orders").size)

            vm.blockingOrderHandled()
            assertNull(vm.state.value.blockingOrder)
            assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)
        }

    private val blockedWithId =
        blocked.replace("\"detail\"", "\"blockingOrderId\":\"$BLOCKING_ID\",\"detail\"")

    @Test
    fun `con el id en el 409 se abre directo, sin buscarlo`() =
        runTest(dispatcher) {
            val vm = blockedByPayment(blockedWithId)

            vm.findBlockingOrder()
            assertEquals(BlockingOrder.Found(BLOCKING_ID), vm.state.value.blockingOrder)
            advanceUntilIdle()

            assertEquals(0, sent("GET", "/customer/orders").size)
        }

    @Test
    fun `el id de un bloqueo anterior no sirve para el siguiente`() =
        runTest(dispatcher) {
            val vm = blockedByPayment(blockedWithId)
            vm.retryLoad()
            advanceUntilIdle()
            handlers["POST /customer/orders"] = { reply(409, blocked) }
            handlers["GET /customer/orders"] = { reply(200, page(SHORT_ID, OTHER_ID)) }
            vm.selectPay(PayMethod.Prepaid)
            vm.confirm()
            advanceUntilIdle()

            vm.findBlockingOrder()
            advanceUntilIdle()

            assertEquals(BlockingOrder.Found(OTHER_ID), vm.state.value.blockingOrder)
        }

    @Test
    fun `al volver del pedido el checkout se vuelve a leer y ya se puede pedir`() =
        runTest(dispatcher) {
            val vm = blockedByPayment(blockedWithId)
            vm.findBlockingOrder()
            vm.blockingOrderHandled()
            advanceUntilIdle()
            assertEquals("todavía no volvió", CheckoutPhase.Blocked, vm.state.value.phase)

            vm.onReturn()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.Form, vm.state.value.phase)
            assertNull(vm.state.value.blockedShortId)
            assertEquals(cart(), cartStore.current())

            handlers["POST /customer/orders"] = { reply(201, CREATED_JSON) }
            vm.selectPay(PayMethod.Prepaid)
            vm.confirm()
            advanceUntilIdle()
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
        }

    @Test
    fun `si sigue sin resolverse, el servidor lo vuelve a decir al confirmar`() =
        runTest(dispatcher) {
            val vm = blockedByPayment(blockedWithId)
            vm.findBlockingOrder()
            vm.blockingOrderHandled()
            vm.onReturn()
            advanceUntilIdle()

            vm.selectPay(PayMethod.Prepaid)
            vm.confirm()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)
            assertEquals(SHORT_ID, vm.state.value.blockedShortId)
            assertEquals(cart(), cartStore.current())
        }

    @Test
    fun `volver sin haber ido al pedido no recarga nada`() =
        runTest(dispatcher) {
            val vm = blockedByPayment()

            vm.onReturn()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)
            assertEquals(0, requests.size)
        }

    @Test
    fun `si no aparece o no se puede leer se va a Mis pedidos`() =
        runTest(dispatcher) {
            val vm = blockedByPayment()

            handlers["GET /customer/orders"] = { reply(200, page("ZZZZ2222", OTHER_ID)) }
            vm.findBlockingOrder()
            advanceUntilIdle()
            assertEquals(BlockingOrder.NotFound, vm.state.value.blockingOrder)

            vm.blockingOrderHandled()
            handlers["GET /customer/orders"] = { reply(404, PROBLEM_404) }
            vm.findBlockingOrder()
            advanceUntilIdle()
            assertEquals(BlockingOrder.NotFound, vm.state.value.blockingOrder)
        }

    @Test
    fun `un historial sin fin no se recorre entero`() =
        runTest(dispatcher) {
            val vm = blockedByPayment()
            handlers["GET /customer/orders"] = { reply(200, page("ZZZZ2222", OTHER_ID, next = "otra")) }

            vm.findBlockingOrder()
            advanceUntilIdle()

            assertEquals(BlockingOrder.NotFound, vm.state.value.blockingOrder)
            assertTrue(sent("GET", "/customer/orders").size in 2..10)
        }

    @Test
    fun `dos toques buscan una sola vez`() =
        runTest(dispatcher) {
            val vm = blockedByPayment()
            handlers["GET /customer/orders"] = { reply(200, page(SHORT_ID, BLOCKING_ID)) }

            vm.findBlockingOrder()
            vm.findBlockingOrder()
            advanceUntilIdle()

            assertEquals(1, sent("GET", "/customer/orders").size)
        }

    @Test
    fun `si cambia la cuenta mientras se busca no se abre el pedido de la anterior`() =
        runTest(dispatcher) {
            val vm = blockedByPayment()
            handlers["GET /customer/orders"] = {
                tokens.token = sessionJwt("user-2")
                session.switchTo("user-2")
                reply(200, page(SHORT_ID, BLOCKING_ID))
            }

            vm.findBlockingOrder()
            advanceUntilIdle()

            assertNull(vm.state.value.blockingOrder)
        }

    private companion object {
        const val SHORT_ID = "AB2CD3EF"
        const val BLOCKING_ID = "77777777-7777-4777-8777-777777777777"
        const val OTHER_ID = "88888888-8888-4888-8888-888888888888"
    }
}
