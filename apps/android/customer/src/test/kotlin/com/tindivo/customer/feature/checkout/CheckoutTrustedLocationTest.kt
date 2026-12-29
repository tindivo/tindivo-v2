package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.PayMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigDecimal

/**
 * CA-CHK-19 (Jesús, 2026-12-27): a un cliente de confianza no se le pide ni se le lee la ubicación en el checkout, aunque ya
 * hubiera dado el permiso. Quien no conste como tal sigue igual: en duda, se lee.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutTrustedLocationTest : CheckoutHarness() {
    private fun orders() = sent("POST", "/customer/orders")

    private fun lastOrder(): JsonObject = Json.parseToJsonElement(bodyOf(orders().last())).jsonObject

    private fun JsonObject.gps(): JsonObject = getValue("gpsValidation").jsonObject

    private fun JsonObject.gpsMethod(): String = gps().getValue("method").jsonPrimitive.content

    private fun paymentOptions(trusted: Boolean) {
        val reason = if (trusted) "trusted" else "prepay_required"
        handlers["GET /customer/payment-options"] = {
            reply(
                200,
                """{"data":{"contraentregaAllowed":$trusted,"prepayRequired":${!trusted},"reason":"$reason"}}""",
            )
        }
    }

    /** La cotización de un cliente de confianza no trae `prepaid`; la de cualquier otro, sí. */
    private fun quote(trusted: Boolean): MockResponse = reply(200, quoteJson(prepaid = !trusted))

    private fun server(trusted: Boolean) {
        paymentOptions(trusted)
        handlers["POST /customer/checkout/quote"] = { quote(trusted) }
    }

    private suspend fun TestScope.ready(pay: PayMethod): CheckoutViewModel {
        fillCart()
        val vm = viewModel()
        advanceUntilIdle()
        vm.choose(pay)
        return vm
    }

    private fun CheckoutViewModel.choose(pay: PayMethod) {
        selectPay(pay)
        if (pay == PayMethod.Cash) selectCash(CashChoice.Exact)
    }

    @Test
    fun `al cliente de confianza no se le lee la ubicacion aunque ya diera el permiso, pague como pague`() =
        runTest(dispatcher) {
            server(trusted = true)
            for (pay in listOf(PayMethod.Cash, PayMethod.Yape)) {
                val vm = ready(pay)

                vm.confirm()
                advanceUntilIdle()

                assertEquals(ORDER_CREATED, vm.state.value.createdOrderId)
                assertNull(vm.state.value.sheet)
                assertEquals("failed", lastOrder().gpsMethod())
                assertNull(lastOrder().gps()["lat"])
            }
            assertEquals(2, orders().size)
            assertTrue("No se lee al confirmar: $gpsReads", gpsReads.isEmpty())
            assertEquals("Ni por adelantado al abrir", 0, gpsPrefetches)
        }

    @Test
    fun `sin constar como de confianza todo sigue igual, se adelanta la lectura y sale con ella`() =
        runTest(dispatcher) {
            server(trusted = false)
            val vm = ready(PayMethod.Cash)

            vm.confirm()
            advanceUntilIdle()

            assertEquals(1, gpsPrefetches)
            assertEquals(1, gpsReads.size)
            assertEquals("gps_high_accuracy", lastOrder().gpsMethod())
        }

    @Test
    fun `si no se pudo leer si es de confianza, en duda se lee`() =
        runTest(dispatcher) {
            server(trusted = true)
            handlers["GET /customer/payment-options"] = { reply(500, problem(500, "internal_error", "x")) }
            val vm = ready(PayMethod.Cash)

            vm.confirm()
            advanceUntilIdle()

            assertEquals(1, gpsReads.size)
            assertEquals("gps_high_accuracy", lastOrder().gpsMethod())
        }

    @Test
    fun `si la cotizacion de ahora no lo confirma, en duda se lee`() =
        runTest(dispatcher) {
            server(trusted = true)
            handlers["POST /customer/checkout/quote"] = { quote(trusted = false) }
            val vm = ready(PayMethod.Yape)
            assertEquals("Se adelanta como a cualquiera", 1, gpsPrefetches)

            vm.confirm()
            advanceUntilIdle()

            assertEquals(1, gpsReads.size)
            assertEquals("gps_high_accuracy", lastOrder().gpsMethod())
        }

    @Test
    fun `si la cotizacion falla no se le lee en silencio, y con la siguiente se decide`() =
        runTest(dispatcher) {
            server(trusted = true)
            handlers["POST /customer/checkout/quote"] = { reply(500, problem(500, "internal_error", "x")) }
            val vm = ready(PayMethod.Cash)
            assertFalse("Sin cotización no se envía nada", vm.state.value.cta.canConfirm)
            assertEquals(0, gpsPrefetches)

            server(trusted = true)
            vm.retryQuote()
            advanceUntilIdle()
            vm.choose(PayMethod.Cash)
            vm.confirm()
            advanceUntilIdle()

            assertEquals(ORDER_CREATED, vm.state.value.createdOrderId)
            assertTrue(gpsReads.isEmpty())
            assertEquals(0, gpsPrefetches)
        }

    @Test
    fun `si deja de ser de confianza al volver a cotizar para enviar, se lee y el pedido sale`() =
        runTest(dispatcher) {
            server(trusted = true)
            val vm = ready(PayMethod.Cash)
            handlers["POST /customer/checkout/quote"] = { quote(trusted = false) }

            vm.confirm()
            advanceUntilIdle()

            assertEquals(1, gpsReads.size)
            assertEquals("gps_high_accuracy", lastOrder().gpsMethod())
            assertEquals(ORDER_CREATED, vm.state.value.createdOrderId)
        }

    @Test
    fun `si deja de serlo justo al enviar, queda puesto pagar por adelantado y el siguiente toque crea el pedido`() =
        runTest(dispatcher) {
            server(trusted = true)
            val vm = ready(PayMethod.Cash)
            handlers["POST /customer/orders"] = {
                server(trusted = false)
                reply(422, problem(422, "validation_error", "Pago adelantado requerido para primer pedido."))
            }

            vm.confirm()
            advanceUntilIdle()

            val state = vm.state.value
            assertEquals(PayMethod.Prepaid, state.pay)
            assertTrue("Se puede confirmar: ${state.cta}", state.cta.canConfirm)
            assertFalse(state.previousPurchase)

            handlers["POST /customer/orders"] = { reply(201, CREATED_JSON) }
            vm.confirm()
            advanceUntilIdle()
            assertEquals("prepaid", lastOrder().getValue("paymentIntent").jsonPrimitive.content)
            assertEquals(ORDER_CREATED, vm.state.value.createdOrderId)
        }

    @Test
    fun `y si prefiere pagar al recibir, desde ahi se le trata como a cualquiera`() =
        runTest(dispatcher) {
            server(trusted = true)
            val vm = ready(PayMethod.Cash)
            handlers["POST /customer/orders"] = {
                server(trusted = false)
                reply(422, problem(422, "validation_error", "Pago adelantado requerido para primer pedido."))
            }
            vm.confirm()
            advanceUntilIdle()
            assertTrue(gpsReads.isEmpty())

            handlers["POST /customer/orders"] = { reply(201, CREATED_JSON) }
            vm.choose(PayMethod.Cash)
            assertTrue("Ahora sí se le pide", vm.state.value.asksForLocation())
            vm.confirm()
            advanceUntilIdle()

            assertEquals("gps_high_accuracy", lastOrder().gpsMethod())
            assertEquals(ORDER_CREATED, vm.state.value.createdOrderId)
        }

    @Test
    fun `si lo sancionan entre cotizar y enviar, solo queda pagar por adelantado y se puede confirmar`() =
        runTest(dispatcher) {
            server(trusted = true)
            val vm = ready(PayMethod.Yape)
            handlers["POST /customer/orders"] = {
                paymentOptions(trusted = false)
                handlers["POST /customer/checkout/quote"] = {
                    reply(200, quoteJson(cashAvailable = false, cashReason = "prepay_required"))
                }
                reply(403, problem(403, "forbidden", "Tu primer pedido debe ser con pago adelantado."))
            }

            vm.confirm()
            advanceUntilIdle()

            assertEquals(PayMethod.Prepaid, vm.state.value.pay)
            assertTrue(vm.state.value.cta.canConfirm)
        }

    @Test
    fun `entra otra cuenta que no es de confianza, y a ella si se le lee`() =
        runTest(dispatcher) {
            server(trusted = true)
            val vm = ready(PayMethod.Cash)
            assertEquals(0, gpsPrefetches)

            server(trusted = false)
            tokens.token = sessionJwt("user-2")
            session.switchTo("user-2")
            advanceUntilIdle()

            assertEquals(1, gpsPrefetches)
            vm.choose(PayMethod.Cash)
            vm.confirm()
            advanceUntilIdle()
            assertEquals(1, gpsReads.size)
            assertEquals("gps_high_accuracy", lastOrder().gpsMethod())
        }

    @Test
    fun `solo no se pide a quien consta como de confianza en las dos respuestas del servidor`() {
        val cash = PayOption(PayMethod.Cash, true, null)
        val prepaid = PayOption(PayMethod.Prepaid, true, null)
        val view = QUOTE_VIEW
        val trusted =
            CheckoutUiState(
                pay = PayMethod.Cash,
                previousPurchase = true,
                quote = view.copy(options = listOf(cash)),
                quoteStatus = QuoteStatus.Ready,
            )

        assertFalse(trusted.asksForLocation())
        assertTrue(trusted.copy(previousPurchase = false).asksForLocation())
        assertTrue(trusted.copy(quote = null).asksForLocation())
        assertTrue(trusted.copy(quoteStatus = QuoteStatus.Failed).asksForLocation())
        assertTrue(trusted.copy(quote = view.copy(options = emptyList())).asksForLocation())
        assertTrue(trusted.copy(quote = view.copy(options = listOf(cash, prepaid))).asksForLocation())
        // Quien no la necesitaba sigue sin necesitarla.
        assertFalse(trusted.copy(previousPurchase = false, pay = PayMethod.Prepaid).asksForLocation())
    }

    private companion object {
        const val ORDER_CREATED = "99999999-9999-4999-8999-999999999999"
        val QUOTE_VIEW =
            BigDecimal("30.00").let {
                QuoteView(it, it, it, false, null, false, it, it, emptyList(), null, listOf(it))
            }
    }
}
