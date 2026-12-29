package com.tindivo.customer.feature.checkout

import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.feature.cart.fingerprint
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset

@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutViewModelTest : CheckoutHarness() {
    private suspend fun TestScope.ready(): CheckoutViewModel {
        fillCart()
        val vm = viewModel()
        advanceUntilIdle()
        return vm
    }

    private fun json(request: RecordedRequest): JsonObject = Json.parseToJsonElement(bodyOf(request)).jsonObject

    private fun JsonObject.absent(key: String) = this[key] == null || this[key] is JsonNull

    private fun orders() = sent("POST", "/customer/orders")

    private fun quotes() = sent("POST", "/customer/checkout/quote")

    @Test
    fun `carga lo que pinta el checkout y deja el pago del ultimo pedido`() =
        runTest(dispatcher) {
            val state = ready().state.value

            assertEquals(CheckoutPhase.Form, state.phase)
            assertEquals(ADDRESS_A, state.selectedAddressId)
            assertEquals("Rosa Quispe", state.name)
            assertEquals(PayMethod.Yape, state.pay)
            assertEquals(QuoteStatus.Ready, state.quoteStatus)
            assertEquals(Cta.Ready(BigDecimal("30.00")), state.cta)
        }

    @Test
    fun `sin bolsa no pide nada al servidor`() =
        runTest(dispatcher) {
            val vm = viewModel()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.EmptyBag, vm.state.value.phase)
            assertTrue(requests.isEmpty())
        }

    @Test
    fun `un perfil bloqueado muestra Cuenta en pausa y no cotiza`() =
        runTest(dispatcher) {
            handlers["GET /customer/profile"] = { reply(200, profileJson(blocked = true)) }

            val vm = ready()

            assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)
            assertTrue(quotes().isEmpty())
        }

    @Test
    fun `al cambiar de direccion recotiza con sus coordenadas y conserva el pago`() =
        runTest(dispatcher) {
            val vm = ready()

            vm.selectAddress(ADDRESS_B)
            advanceUntilIdle()

            assertEquals(2, quotes().size)
            assertTrue(bodyOf(quotes().last()).contains("-9.4"))
            assertEquals(PayMethod.Yape, vm.state.value.pay)
        }

    @Test
    fun `si la cotizacion nueva ya no permite el efectivo, el pago vuelve al valor por defecto`() =
        runTest(dispatcher) {
            val vm = ready()
            vm.selectPay(PayMethod.Cash)
            vm.selectCash(CashChoice.Exact)
            handlers["POST /customer/checkout/quote"] = {
                reply(200, quoteJson(total = "90.00", cashAvailable = false, cashReason = "exceeds_threshold"))
            }

            vm.selectAddress(ADDRESS_B)
            advanceUntilIdle()

            assertEquals(PayMethod.Prepaid, vm.state.value.pay)
            assertEquals(CashChoice.None, vm.state.value.cash)
            // No se cambia en silencio: el mismo aviso que al confirmar.
            assertEquals(CheckoutMessage.OptionsChanged, vm.state.value.message)
        }

    @Test
    fun `si al pasar a recojo queda otro metodo de pago, se avisa`() =
        runTest(dispatcher) {
            val vm = ready()
            vm.selectPay(PayMethod.Cash)

            vm.setMethod(DeliveryChoice.Pickup)
            advanceUntilIdle()

            assertEquals(PayMethod.Prepaid, vm.state.value.pay)
            assertEquals(CheckoutMessage.OptionsChanged, vm.state.value.message)
        }

    @Test
    fun `si la cotizacion falla al pasar a recojo, el aviso del pago sale al reintentar`() =
        runTest(dispatcher) {
            val vm = ready()
            val works = handlers.getValue("POST /customer/checkout/quote")
            handlers["POST /customer/checkout/quote"] = { reply(422, problem(422, "validation_error", "x")) }
            vm.setMethod(DeliveryChoice.Pickup)
            advanceUntilIdle()
            assertEquals(CheckoutMessage.QuoteFailed, vm.state.value.message)

            handlers["POST /customer/checkout/quote"] = works
            vm.retryQuote()
            advanceUntilIdle()

            assertEquals(PayMethod.Prepaid, vm.state.value.pay)
            assertEquals(CheckoutMessage.OptionsChanged, vm.state.value.message)
        }

    @Test
    fun `el metodo que se propone al abrir, o el que sigue valiendo, no avisa de nada`() =
        runTest(dispatcher) {
            val vm = ready()
            assertEquals(PayMethod.Yape, vm.state.value.pay)
            assertNull(vm.state.value.message)

            vm.selectAddress(ADDRESS_B)
            advanceUntilIdle()

            assertEquals(PayMethod.Yape, vm.state.value.pay)
            assertNull(vm.state.value.message)
        }

    @Test
    fun `si no habia metodo elegido, el unico del recojo se propone sin aviso`() =
        runTest(dispatcher) {
            handlers["GET /customer/orders"] = { reply(200, ordersJson(null)) }
            val vm = ready()
            assertNull(vm.state.value.pay)

            vm.setMethod(DeliveryChoice.Pickup)
            advanceUntilIdle()

            assertEquals(PayMethod.Prepaid, vm.state.value.pay)
            assertNull(vm.state.value.message)
        }

    @Test
    fun `si cambia la bolsa recotiza`() =
        runTest(dispatcher) {
            val vm = ready()

            cartStore.setQuantity(cart().lines.first().signature, 3, "user-1")
            advanceUntilIdle()

            assertEquals(2, quotes().size)
            assertEquals(
                3,
                vm.state.value.lines
                    .first()
                    .quantity,
            )
        }

    @Test
    fun `si el total cambio antes de crear no crea nada y enseña el total nuevo`() =
        runTest(dispatcher) {
            val vm = ready()
            vm.selectPay(PayMethod.Cash)
            vm.selectCash(CashChoice.Exact)
            advanceUntilIdle()
            quoteTotal = "35.00"

            vm.confirm()
            advanceUntilIdle()

            assertTrue(orders().isEmpty())
            assertEquals(CheckoutMessage.TotalChanged(BigDecimal("35.00")), vm.state.value.message)
            assertEquals(
                BigDecimal("35.00"),
                vm.state.value.quote
                    ?.total,
            )
            assertEquals(false, vm.state.value.sending)

            vm.confirm()
            advanceUntilIdle()

            assertEquals(1, orders().size)
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
        }

    @Test
    fun `crea el pedido con el cuerpo exacto, vacia la bolsa y abre el detalle`() =
        runTest(dispatcher) {
            val vm = ready()
            vm.selectPay(PayMethod.Cash)
            vm.selectCash(CashChoice.Bill(BigDecimal("50.00")))
            vm.setNote("Toca el timbre")

            vm.confirm()
            advanceUntilIdle()

            val request = orders().single()
            val body = json(request)
            assertEquals("delivery", body.getValue("deliveryMethod").jsonPrimitive.content)
            assertEquals("pending_cash", body.getValue("paymentIntent").jsonPrimitive.content)
            assertEquals("Rosa Quispe", body.getValue("customerName").jsonPrimitive.content)
            assertEquals("999888777", body.getValue("customerPhone").jsonPrimitive.content)
            assertEquals("Jr. Lima 123", body.getValue("deliveryAddress").jsonPrimitive.content)
            assertEquals("Toca el timbre", body.getValue("customerNotes").jsonPrimitive.content)
            assertEquals("50.00", body.getValue("cashPayingWith").jsonPrimitive.content)
            assertFalse(body.absent("gpsValidation"))
            assertTrue(body.absent("pickupTiming"))
            val item =
                body
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals(ITEM_ID, item.getValue("menuItemId").jsonPrimitive.content)
            assertEquals("2", item.getValue("quantity").jsonPrimitive.content)
            assertNotNull(request.headers["Idempotency-Key"])
            assertEquals(CheckoutPhase.Opening, vm.state.value.phase)
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
            assertNull(cartStore.current())
        }

    @Test
    fun `el efectivo solo viaja en delivery con efectivo`() =
        runTest(dispatcher) {
            val vm = ready()
            vm.selectPay(PayMethod.Yape)

            vm.confirm()
            advanceUntilIdle()

            val body = json(orders().single())
            assertEquals("pending_yape", body.getValue("paymentIntent").jsonPrimitive.content)
            assertTrue(body.absent("cashPayingWith"))
        }

    @Test
    fun `un doble toque crea un solo pedido`() =
        runTest(dispatcher) {
            val vm = ready()

            vm.confirm()
            vm.confirm()
            advanceUntilIdle()
            vm.confirm()
            advanceUntilIdle()

            assertEquals(1, orders().size)
        }

    @Test
    fun `al pasar de delivery a recojo la cotizacion vieja no queda como elegible`() =
        runTest(dispatcher) {
            val vm = ready()
            assertTrue(vm.state.value.quote != null)

            vm.setMethod(DeliveryChoice.Pickup)

            assertNull(vm.state.value.quote)
            assertNull(vm.state.value.pay)
            advanceUntilIdle()
            assertEquals(
                listOf(PayMethod.Prepaid),
                vm.state.value.quote
                    ?.options
                    ?.map { it.method },
            )
        }

    @Test
    fun `el recojo es prepago, manda pickupTiming later sin preguntarlo y nada de la entrega`() =
        runTest(dispatcher) {
            val vm = ready()
            vm.setNote("sin ají")
            vm.setMethod(DeliveryChoice.Pickup)
            advanceUntilIdle()

            assertEquals(PayMethod.Prepaid, vm.state.value.pay)
            val quote = json(quotes().last())
            assertEquals("later", quote.getValue("pickupTiming").jsonPrimitive.content)
            assertTrue(quote.absent("coordinates"))

            vm.confirm()
            advanceUntilIdle()

            val body = json(orders().single())
            assertEquals("pickup", body.getValue("deliveryMethod").jsonPrimitive.content)
            assertEquals("prepaid", body.getValue("paymentIntent").jsonPrimitive.content)
            assertEquals("later", body.getValue("pickupTiming").jsonPrimitive.content)
            listOf(
                "cashPayingWith",
                "deliveryAddress",
                "deliveryReference",
                "customerNotes",
                "coordinates",
                "gpsValidation",
            ).forEach { assertTrue(it, body.absent(it)) }
        }

    @Test
    fun `el cuerpo del recojo es el del vector que el esquema real del contrato acepta`() =
        runTest(dispatcher) {
            val vm = ready()
            vm.setMethod(DeliveryChoice.Pickup)
            advanceUntilIdle()
            vm.confirm()
            advanceUntilIdle()

            val vector =
                Json
                    .parseToJsonElement(
                        requireNotNull(javaClass.getResourceAsStream("/fixtures/vectores/crear-pedido-recojo.json")) {
                            "falta el recurso fixtures/vectores/crear-pedido-recojo.json"
                        }.bufferedReader().readText(),
                    ).jsonObject
            assertEquals(vector.getValue("cuerpo").jsonObject, json(orders().single()))
        }

    @Test
    fun `la hora de cierre del recojo sale con la hora del servidor, no con la del celular`() =
        runTest(dispatcher) {
            // El servidor dice lunes 26-10-2026 a las 12:00 de Lima; el celular cree que es domingo, que no abre.
            val phone = Clock.fixed(Instant.parse("2026-10-25T17:00:00Z"), ZoneOffset.UTC)
            serverClock = ServerClock(phone, nanos = { 0L }).apply { sync("2026-10-26T17:00:00Z") }
            handlers["GET /public/businesses/$BUSINESS_ID"] = {
                reply(
                    200,
                    businessJson(
                        schedule =
                            """[{"day_of_week":0,"is_open":true,"shift1_start":"11:00","shift1_end":"22:00",
                            "shift2_start":null,"shift2_end":null}]""",
                    ),
                )
            }

            assertEquals("22:00", ready().state.value.closesAt)
        }

    @Test
    fun `sin recojo en el negocio no se ofrece`() =
        runTest(dispatcher) {
            handlers["GET /public/businesses/$BUSINESS_ID"] = { reply(200, businessJson(pickup = false)) }
            val vm = ready()

            vm.setMethod(DeliveryChoice.Pickup)
            advanceUntilIdle()

            assertEquals(DeliveryChoice.Delivery, vm.state.value.method)
            assertEquals(1, quotes().size)
        }

    @Test
    fun `el 422 del primer pedido enseña el texto del servidor y pasa a prepago sin reenviar`() =
        runTest(dispatcher) {
            val detail = "Pago adelantado requerido para primer pedido."
            handlers["POST /customer/orders"] = { reply(422, problem(422, "validation_error", detail)) }
            val vm = ready()
            vm.selectPay(PayMethod.Cash)
            vm.selectCash(CashChoice.Exact)

            vm.confirm()
            advanceUntilIdle()

            assertEquals(1, orders().size)
            assertEquals(PayMethod.Prepaid, vm.state.value.pay)
            assertEquals(CheckoutMessage.Server(detail), vm.state.value.message)
            assertEquals(CheckoutPhase.Form, vm.state.value.phase)
            assertEquals(false, vm.state.value.sending)
        }

    @Test
    fun `CA-T4-3 el 422 de prepago obligatorio a un pending_yape pasa a prepago sin perder el formulario`() =
        runTest(dispatcher) {
            handlers["POST /customer/orders"] = {
                reply(422, problem(422, "validation_error", "Pago adelantado requerido.", "prepay_required"))
            }
            val vm = ready()
            vm.selectPay(PayMethod.Yape)
            vm.setNote("Portón azul")
            val before = vm.state.value

            vm.confirm()
            advanceUntilIdle()

            assertEquals("pending_yape", json(orders().single()).getValue("paymentIntent").jsonPrimitive.content)
            val after = vm.state.value
            assertEquals(PayMethod.Prepaid, after.pay)
            assertEquals(CheckoutMessage.PrepayRequired, after.message)
            assertEquals(CheckoutPhase.Form, after.phase)
            assertEquals(before.note, after.note)
            assertEquals(before.selectedAddressId, after.selectedAddressId)
            assertEquals(before.name, after.name)
            assertEquals(before.lines, after.lines)
            assertEquals(false, after.sending)
        }

    @Test
    fun `la reason account_blocked con el texto real del servidor muestra Cuenta en pausa`() =
        runTest(dispatcher) {
            val detail =
                "Por razones operativas, no podemos procesar tu pedido en este momento. " +
                    "Escribenos para regularizar."
            handlers["POST /customer/orders"] = {
                reply(422, problem(422, "validation_error", detail, "account_blocked"))
            }
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)
            // Con el code, la vista usa sus propios textos y no enseña el del servidor.
            assertNull(vm.state.value.blockedDetail)
        }

    @Test
    fun `PB-1 el 409 payment_blocked muestra la vista de bloqueo con el short_id del pedido que bloquea`() =
        runTest(dispatcher) {
            handlers["POST /customer/orders"] = {
                reply(
                    409,
                    """{"type":"about:blank","title":"conflict","status":409,"code":"conflict",""" +
                        """"reason":"payment_blocked","blockingShortId":"AB2CD3EF",""" +
                        """"detail":"No puedes hacer un pedido nuevo hasta resolver el pedido #AB2CD3EF."}""",
                )
            }
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            assertEquals(1, orders().size)
            assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)
            assertEquals("AB2CD3EF", vm.state.value.blockedShortId)
            // La vista explica el caso con sus textos y el short_id; no enseña el detail del servidor.
            assertNull(vm.state.value.blockedDetail)
            assertEquals(false, vm.state.value.sending)
        }

    @Test
    fun `PB-1 la cuenta en pausa no trae short_id de pago`() =
        runTest(dispatcher) {
            handlers["POST /customer/orders"] = {
                reply(422, problem(422, "validation_error", "Por razones operativas.", "account_blocked"))
            }
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)
            assertNull(vm.state.value.blockedShortId)
        }

    @Test
    fun `sin reason, un texto que habla de bloqueo sigue mostrando Cuenta en pausa (respaldo)`() =
        runTest(dispatcher) {
            handlers["POST /customer/orders"] = {
                reply(403, problem(403, "forbidden", "Tu cuenta está bloqueada por incidentes."))
            }
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)
        }

    @Test
    fun `la reason prepay_required pasa a prepago con su texto propio, tambien en un 403`() =
        runTest(dispatcher) {
            handlers["POST /customer/orders"] = {
                reply(
                    403,
                    problem(403, "forbidden", "Tu primer pedido debe ser con pago adelantado.", "prepay_required"),
                )
            }
            val vm = ready()
            vm.selectPay(PayMethod.Cash)
            vm.selectCash(CashChoice.Exact)

            vm.confirm()
            advanceUntilIdle()

            assertEquals(PayMethod.Prepaid, vm.state.value.pay)
            assertEquals(CheckoutMessage.PrepayRequired, vm.state.value.message)
            assertEquals(CheckoutPhase.Form, vm.state.value.phase)
        }

    private suspend fun TestScope.rejectionShows(
        status: Int,
        code: String,
        reason: String?,
        expected: CheckoutMessage,
    ) {
        handlers["POST /customer/orders"] = { reply(status, problem(status, code, "texto crudo del servidor", reason)) }
        val vm = ready()

        vm.confirm()
        advanceUntilIdle()

        assertEquals(expected, vm.state.value.message)
        assertEquals(CheckoutPhase.Form, vm.state.value.phase)
    }

    @Test
    fun `la reason item_unavailable da su aviso propio y no el texto del servidor`() =
        runTest(dispatcher) {
            rejectionShows(422, "validation_error", "item_unavailable", CheckoutMessage.ItemUnavailable)
        }

    @Test
    fun `la reason business_unavailable da su aviso propio y no el texto del servidor`() =
        runTest(dispatcher) {
            rejectionShows(409, "conflict", "business_unavailable", CheckoutMessage.BusinessUnavailable)
        }

    @Test
    fun `la reason out_of_coverage da su aviso propio y no el texto del servidor`() =
        runTest(dispatcher) {
            rejectionShows(422, "validation_error", "out_of_coverage", CheckoutMessage.OutOfCoverage)
        }

    @Test
    fun `la reason cash_amount_invalid da su aviso propio y no el texto del servidor`() =
        runTest(dispatcher) {
            rejectionShows(422, "validation_error", "cash_amount_invalid", CheckoutMessage.CashAmountInvalid)
        }

    @Test
    fun `una reason que la app no conoce no decide nada y el aviso es el del texto del servidor`() =
        runTest(dispatcher) {
            rejectionShows(422, "validation_error", "razon_nueva", CheckoutMessage.Server("texto crudo del servidor"))
        }

    private suspend fun TestScope.unknownCodeIsGeneric(
        reason: String,
        detail: String,
    ) {
        handlers["POST /customer/orders"] = { reply(422, problem(422, "codigo_nuevo", detail, reason)) }
        val vm = ready()
        vm.selectPay(PayMethod.Cash)
        vm.selectCash(CashChoice.Exact)

        vm.confirm()
        advanceUntilIdle()

        assertEquals(CheckoutMessage.Generic, vm.state.value.message)
        assertEquals(CheckoutPhase.Form, vm.state.value.phase)
        assertEquals(PayMethod.Cash, vm.state.value.pay)
    }

    @Test
    fun `un code desconocido con reason account_blocked da el aviso generico`() =
        runTest(dispatcher) { unknownCodeIsGeneric("account_blocked", "Tu cuenta está bloqueada") }

    @Test
    fun `un code desconocido con reason prepay_required no cambia a prepago`() =
        runTest(dispatcher) { unknownCodeIsGeneric("prepay_required", "Pago adelantado requerido") }

    @Test
    fun `un code desconocido con reason item_unavailable da el aviso generico`() =
        runTest(dispatcher) { unknownCodeIsGeneric("item_unavailable", "x") }

    @Test
    fun `un code desconocido con reason business_unavailable da el aviso generico`() =
        runTest(dispatcher) { unknownCodeIsGeneric("business_unavailable", "x") }

    @Test
    fun `un code desconocido con reason out_of_coverage da el aviso generico`() =
        runTest(dispatcher) { unknownCodeIsGeneric("out_of_coverage", "x") }

    @Test
    fun `un code desconocido con reason cash_amount_invalid da el aviso generico`() =
        runTest(dispatcher) { unknownCodeIsGeneric("cash_amount_invalid", "x") }

    @Test
    fun `un code desconocido sin reason que habla de bloqueo ya no muestra Cuenta en pausa`() =
        runTest(dispatcher) { unknownCodeIsGeneric("ninguna", "Tu cuenta está bloqueada") }

    private suspend fun TestScope.foreignErrorDecidesNothing(
        status: Int,
        code: String,
    ) {
        val detail = "Tu cuenta está bloqueada"
        handlers["POST /customer/orders"] = { reply(status, problem(status, code, detail, "prepay_required")) }
        val vm = ready()
        vm.selectPay(PayMethod.Cash)
        vm.selectCash(CashChoice.Exact)

        vm.confirm()
        advanceUntilIdle()

        assertEquals(CheckoutPhase.Form, vm.state.value.phase)
        assertEquals(PayMethod.Cash, vm.state.value.pay)
        assertEquals(CheckoutMessage.Server(detail), vm.state.value.message)
    }

    @Test
    fun `un 429 conocido pero ajeno al rechazo no decide por reason ni por el texto`() =
        runTest(dispatcher) { foreignErrorDecidesNothing(429, "rate_limited") }

    @Test
    fun `un 404 conocido pero ajeno al rechazo no decide por reason ni por el texto`() =
        runTest(dispatcher) { foreignErrorDecidesNothing(404, "not_found") }

    @Test
    fun `un error del servidor conserva la clave y no se reenvia con otra`() =
        runTest(dispatcher) {
            handlers["POST /customer/orders"] = { reply(500, problem(500, "internal_error", "x")) }
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            val keys = orders().map { it.headers["Idempotency-Key"] }.toSet()
            assertEquals(1, keys.size)
            assertEquals(keys.single(), ledgerStore.ledger.attempts["user-1"]?.key)
            assertEquals(CheckoutMessage.Generic, vm.state.value.message)
            assertEquals(CheckoutPhase.Form, vm.state.value.phase)
        }

    @Test
    fun `con el local cerrado lo dice cada vez que se toca, nunca que todavia se esta procesando`() =
        runTest(dispatcher) {
            val closed = "El restaurante está cerrado ahora. Abre hoy a las 18:00."
            handlers["POST /customer/orders"] = { reply(409, problem(409, "conflict", closed)) }
            val vm = ready()

            repeat(2) {
                vm.confirm()
                advanceUntilIdle()
                assertEquals(CheckoutMessage.Server(closed), vm.state.value.message)
            }

            assertEquals(2, orders().size)
            assertEquals(
                "La misma clave: no se duplica nada",
                1,
                orders().map { it.headers["Idempotency-Key"] }.toSet().size,
            )
            assertNotNull(cartStore.current())
        }

    @Test
    fun `un envio anterior en vuelo pide esperar`() =
        runTest(dispatcher) {
            val attempt = Attempt(newUuid(), "x", AttemptPhase.InFlight, System.currentTimeMillis(), false)
            ledgerStore.ledger = Ledger(attempts = mapOf("user-1" to attempt))
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            assertTrue(orders().isEmpty())
            assertEquals(CheckoutMessage.StillProcessing, vm.state.value.message)
        }

    @Test
    fun `si el intento anterior ya creo el pedido lo abre sin enviar otro`() =
        runTest(dispatcher) {
            val old = System.currentTimeMillis() - ONE_HOUR_MS
            val attempt = Attempt(newUuid(), cart().fingerprint(), AttemptPhase.Uncertain, old, true)
            ledgerStore.ledger = Ledger(attempts = mapOf("user-1" to attempt))
            lookup.next = LookupResult.Created(AttemptOrder(ORDER_ID, "ABCD2345", OrderLife.Open))
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            assertTrue(orders().isEmpty())
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
            assertNull(cartStore.current())
        }

    /** Un envío de ayer sin respuesta que sí creó el pedido [OLD_ORDER], hecho con la bolsa de huella [fingerprint]. */
    private fun uncertainSinceYesterday(fingerprint: String) {
        val yesterday = System.currentTimeMillis() - 24 * ONE_HOUR_MS
        val attempt = Attempt(newUuid(), fingerprint, AttemptPhase.InFlight, yesterday, false)
        ledgerStore.ledger = Ledger(attempts = mapOf("user-1" to attempt))
    }

    @Test
    fun `A-1 si el pedido de ayer ya se entrego, confirmar crea el de hoy y no abre el viejo`() =
        runTest(dispatcher) {
            uncertainSinceYesterday(cart().fingerprint())
            val oldKey = ledgerStore.ledger.attempts["user-1"]?.key
            lookup.next = LookupResult.Created(deliveredOrder())
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            assertEquals(1, orders().size)
            assertTrue(oldKey != orders().single().headers["Idempotency-Key"])
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
            assertNull(cartStore.current())
        }

    @Test
    fun `A-1 si el pedido de ayer sigue vivo y hoy la bolsa es otra, no la vacia y manda a revisar Mis pedidos`() =
        runTest(dispatcher) {
            uncertainSinceYesterday("otra-bolsa")
            lookup.next = LookupResult.Created(liveOrder())
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            assertTrue(orders().isEmpty())
            assertNull(vm.state.value.createdOrderId)
            assertEquals(CheckoutPhase.Reconcile, vm.state.value.phase)
            assertTrue("Consta que llegó", vm.state.value.earlierOrderArrived)
            assertNotNull(cartStore.current())
        }

    @Test
    fun `si consta que el pedido anterior llego, se puede hacer otro sin abrir antes Mis pedidos`() =
        runTest(dispatcher) {
            uncertainSinceYesterday("otra-bolsa")
            val oldKey = ledgerStore.ledger.attempts["user-1"]?.key
            lookup.next = LookupResult.Created(liveOrder())
            val vm = ready()
            vm.confirm()
            advanceUntilIdle()

            vm.acknowledgeAndRetry()
            advanceUntilIdle()

            assertEquals(1, orders().size)
            assertTrue(oldKey != orders().single().headers["Idempotency-Key"])
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
        }

    @Test
    fun `si el reenvio automatico dice cerrado pero la primera copia crea el pedido, no vacia la bolsa nueva`() =
        runTest(dispatcher) {
            val closed = "El restaurante está cerrado ahora. Abre hoy a las 18:00."
            val first =
                ArrayDeque(
                    listOf(
                        reply(503, problem(503, "internal_error", "x")),
                        reply(409, problem(409, "conflict", closed)),
                    ),
                )
            handlers["POST /customer/orders"] = { first.removeFirst() }
            lookup.next = LookupResult.NotFound
            val vm = ready()
            vm.confirm()
            advanceUntilIdle()
            assertEquals(2, orders().size)

            // Cambia de bolsa; mientras sale, la primera copia de la anterior termina y crea su pedido.
            fillCart(quantity = 3)
            handlers["POST /customer/orders"] = {
                lookup.next = LookupResult.Created(liveOrder())
                reply(409, problem(409, "idempotency_conflict", "La clave ya se usó con otra petición."))
            }
            vm.confirm()
            advanceUntilIdle()

            assertEquals(3, orders().size)
            assertNull(vm.state.value.createdOrderId)
            assertEquals(CheckoutPhase.Reconcile, vm.state.value.phase)
            assertEquals(cart(quantity = 3).fingerprint(), cartStore.current()?.fingerprint())
        }

    @Test
    fun `si no se puede saber como esta el pedido de ayer, no se dice que llego`() =
        runTest(dispatcher) {
            uncertainSinceYesterday("otra-bolsa")
            lookup.next = LookupResult.Created(liveOrder().copy(life = OrderLife.Unknown))
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.Reconcile, vm.state.value.phase)
            assertFalse(vm.state.value.earlierOrderArrived)
            assertNotNull(cartStore.current())

            // No consta: sin abrir «Mis pedidos» no se puede seguir.
            vm.acknowledgeAndRetry()
            advanceUntilIdle()
            assertEquals(CheckoutPhase.Reconcile, vm.state.value.phase)
            assertTrue(orders().isEmpty())
        }

    private fun deliveredOrder() = AttemptOrder(OLD_ORDER, "ABCD2345", OrderLife.Closed)

    private fun liveOrder() = AttemptOrder(OLD_ORDER, "ABCD2345", OrderLife.Open)

    @Test
    fun `si no consta el pedido anterior pide revisar Mis pedidos y reintenta una vez`() =
        runTest(dispatcher) {
            ledgerStore.ledger = Ledger(lost = true)
            val vm = ready()

            vm.confirm()
            advanceUntilIdle()
            assertEquals(CheckoutPhase.Reconcile, vm.state.value.phase)
            assertTrue(orders().isEmpty())

            vm.acknowledgeAndRetry()
            advanceUntilIdle()
            assertEquals(CheckoutPhase.Reconcile, vm.state.value.phase)
            assertTrue(orders().isEmpty())

            vm.ordersOpened()
            vm.acknowledgeAndRetry()
            advanceUntilIdle()

            assertEquals(1, orders().size)
            assertEquals(ORDER_ID, vm.state.value.createdOrderId)
        }

    @Test
    fun `si el disco no deja olvidar el pedido anterior no se envia nada y se puede volver a tocar`() =
        runTest(dispatcher) {
            ledgerStore.ledger = Ledger(lost = true)
            val vm = ready()
            vm.confirm()
            advanceUntilIdle()
            vm.ordersOpened()
            ledgerStore.failForget = true

            vm.acknowledgeAndRetry()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.Reconcile, vm.state.value.phase)
            assertEquals(CheckoutMessage.Generic, vm.state.value.message)
            assertFalse(vm.state.value.sending)
            assertTrue(orders().isEmpty())

            ledgerStore.failForget = false
            vm.acknowledgeAndRetry()
            advanceUntilIdle()
            assertEquals(1, orders().size)
        }

    @Test
    fun `una cotizacion con un importe ilegible no deja confirmar`() =
        runTest(dispatcher) {
            handlers["POST /customer/checkout/quote"] = { reply(200, quoteJson(subtotalText = "25.5")) }
            val vm = ready()

            assertEquals(Cta.QuoteProblem, vm.state.value.cta)
            vm.confirm()
            advanceUntilIdle()

            assertTrue(orders().isEmpty())
        }

    @Test
    fun `sin telefono verificado no se puede confirmar`() =
        runTest(dispatcher) {
            handlers["GET /customer/profile"] = { reply(200, profileJson(verified = false)) }
            val vm = ready()

            assertEquals(Cta.NeedPhone, vm.state.value.cta)
            vm.confirm()
            advanceUntilIdle()

            assertTrue(orders().isEmpty())
        }

    @Test
    fun `al cerrar la sesion pide entrar`() =
        runTest(dispatcher) {
            val vm = ready()

            session.signOut()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.SignInRequired, vm.state.value.phase)
        }

    @Test
    fun `con la bolsa vacia, al entrar una cuenta tras cerrar la sesion deja de pedir que entre`() =
        runTest(dispatcher) {
            val vm = viewModel()
            advanceUntilIdle()
            session.signOut()
            advanceUntilIdle()
            assertEquals(CheckoutPhase.SignInRequired, vm.state.value.phase)

            session.switchTo("user-1")
            advanceUntilIdle()

            assertEquals(CheckoutPhase.EmptyBag, vm.state.value.phase)
            assertTrue(requests.isEmpty())
        }

    @Test
    fun `si no carga el perfil ofrece reintentar`() =
        runTest(dispatcher) {
            handlers["GET /customer/profile"] = { reply(500, problem(500, "internal_error", "x")) }
            val vm = ready()
            assertEquals(CheckoutPhase.LoadFailed, vm.state.value.phase)

            handlers["GET /customer/profile"] = { reply(200, profileJson()) }
            vm.retryLoad()
            advanceUntilIdle()

            assertEquals(CheckoutPhase.Form, vm.state.value.phase)
        }

    private fun newUuid() =
        java.util.UUID
            .randomUUID()
            .toString()

    private companion object {
        const val OLD_ORDER = "77777777-7777-4777-8777-777777777777"
        const val ONE_HOUR_MS = 3_600_000L
    }
}
