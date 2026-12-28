package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.cart.CartLine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.math.BigDecimal
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Lo que se enseña, los datos del negocio, la cotización y el envío salen de la misma bolsa (C1C-001), aunque la bolsa
 * cambie por otra de igual total mientras el checkout carga, con el formulario abierto o al enviar. La respuesta se
 * retiene en el servidor (la red va por hilos reales de [ControlledIo]); no hay esperas por tiempo.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutBagChangeTest : CheckoutHarness() {
    private val io = ControlledIo(dispatcher)
    private val reached = CountDownLatch(1)
    private val release = CountDownLatch(1)

    @Before
    fun controlledIo() {
        wire(io)
        handlers["GET /public/businesses/$OTHER_BUSINESS"] = {
            reply(
                200,
                businessJson(pickup = false)
                    .replace(BUSINESS_ID, OTHER_BUSINESS)
                    .replace("Pollería Don Lucho", OTHER_NAME)
                    .replace("\"estimated_eta_min\":25", "\"estimated_eta_min\":10"),
            )
        }
    }

    /** Nada de este test sigue en un hilo real cuando termina. */
    @After
    fun drainIo() {
        release.countDown()
        io.awaitIdle()
        io.controlled = false
    }

    private fun TestScope.settle() {
        do {
            advanceUntilIdle()
        } while (io.awaitIdle())
    }

    /** Hace [start], retiene la respuesta de [route] en el servidor, corre [whileHeld] y la suelta. */
    private suspend fun TestScope.holding(
        route: String,
        start: () -> Unit,
        whileHeld: suspend () -> Unit,
    ) {
        io.controlled = true
        val answer = handlers.getValue(route)
        var held = false
        handlers[route] = { request ->
            if (!held) {
                held = true
                reached.countDown()
                check(release.await(WAIT_SECONDS, TimeUnit.SECONDS))
            }
            answer(request)
        }
        start()
        runCurrent()
        check(reached.await(WAIT_SECONDS, TimeUnit.SECONDS))
        whileHeld()
        release.countDown()
        settle()
    }

    /** La bolsa pasa a ser de otro plato con el mismo precio y la misma cantidad: el total no delata el cambio. */
    private suspend fun TestScope.changeBag(businessId: String = BUSINESS_ID) {
        val name = if (businessId == BUSINESS_ID) "Pollería Don Lucho" else OTHER_NAME
        cartStore.replace(
            businessId,
            name,
            CartLine(OTHER_ITEM, "Lomo saltado", BigDecimal("12.50"), emptyList(), null, 2, null),
        )
        advanceUntilIdle()
    }

    private fun shownLines(vm: CheckoutViewModel) =
        vm.state.value.lines
            .map { it.name }

    private fun assertIsOtherBag(
        request: RecordedRequest,
        businessId: String,
    ) {
        val body = bodyOf(request)
        assertTrue(body, body.contains(OTHER_ITEM) && body.contains(businessId))
        assertFalse(body, body.contains(ITEM_ID))
    }

    /** Se ve la bolsa nueva, se cotizó con ella y es la que sale al confirmar. */
    private fun TestScope.assertShowsQuotesAndSendsTheNewBag(
        vm: CheckoutViewModel,
        businessId: String,
    ) {
        assertEquals(listOf("Lomo saltado"), shownLines(vm))
        assertIsOtherBag(sent("POST", "/customer/checkout/quote").last(), businessId)

        vm.confirm()
        settle()

        assertIsOtherBag(sent("POST", "/customer/orders").single(), businessId)
        assertEquals(ORDER_ID, vm.state.value.createdOrderId)
    }

    private fun assertIsOtherBusiness(vm: CheckoutViewModel) {
        val state = vm.state.value
        assertEquals(CheckoutPhase.Form, state.phase)
        assertEquals(OTHER_NAME, state.businessName)
        assertEquals(10, state.etaMin)
        assertFalse(state.acceptsPickup)
    }

    @Test
    fun `C1C-001 si la bolsa cambia mientras carga se ve, se cotiza y se envia la nueva`() =
        runTest(dispatcher) {
            fillCart()
            lateinit var vm: CheckoutViewModel

            holding("GET /customer/profile", start = { vm = viewModel() }) { changeBag() }

            assertShowsQuotesAndSendsTheNewBag(vm, BUSINESS_ID)
        }

    @Test
    fun `C1C-001 si mientras carga la bolsa pasa a otro negocio se leen los datos de ese`() =
        runTest(dispatcher) {
            fillCart()
            lateinit var vm: CheckoutViewModel

            holding("GET /customer/profile", start = { vm = viewModel() }) { changeBag(OTHER_BUSINESS) }

            assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }

    @Test
    fun `C1C-001 con el formulario abierto, pasar a otro negocio lee los datos de ese`() =
        runTest(dispatcher) {
            fillCart()
            val vm = viewModel()
            settle()
            assertTrue(vm.state.value.acceptsPickup)

            changeBag(OTHER_BUSINESS)
            settle()

            assertIsOtherBusiness(vm)
            assertNull(vm.state.value.message)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }

    @Test
    fun `C1C-001 si al confirmar la bolsa pasa a otro negocio no sale nada y se revisa la nueva`() =
        runTest(dispatcher) {
            fillCart()
            val vm = viewModel()
            settle()
            check(vm.state.value.cta.canConfirm)

            holding("POST /customer/checkout/quote", start = vm::confirm) { changeBag(OTHER_BUSINESS) }

            assertTrue(sent("POST", "/customer/orders").isEmpty())
            assertEquals(CheckoutMessage.OptionsChanged, vm.state.value.message)
            assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }

    /** En «Revisa Mis pedidos» no se ven las líneas: «hacer este pedido» no puede enviar una bolsa que nadie revisó. */
    private fun TestScope.reachReconcile(): CheckoutViewModel {
        ledgerStore.ledger = Ledger(lost = true)
        val vm = viewModel()
        settle()
        vm.confirm()
        settle()
        check(vm.state.value.phase == CheckoutPhase.Reconcile)
        vm.ordersOpened()
        return vm
    }

    private fun changedWhileReconciling(businessId: String) =
        runTest(dispatcher) {
            fillCart()
            val vm = reachReconcile()
            changeBag(businessId)

            vm.acknowledgeAndRetry()
            settle()

            assertTrue(sent("POST", "/customer/orders").isEmpty())
            assertEquals(CheckoutPhase.Form, vm.state.value.phase)
            assertEquals(CheckoutMessage.OptionsChanged, vm.state.value.message)
            if (businessId == OTHER_BUSINESS) assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, businessId)
        }

    @Test
    fun `C1C-001 una bolsa cambiada en Revisa Mis pedidos se revisa antes de enviarse`() =
        changedWhileReconciling(BUSINESS_ID)

    @Test
    fun `C1C-001 una bolsa de otro negocio en Revisa Mis pedidos se revisa antes de enviarse`() =
        changedWhileReconciling(OTHER_BUSINESS)

    private companion object {
        const val OTHER_BUSINESS = "7a7a7a7a-6d3c-4a7b-9e10-1a2b3c4d5e6f"
        const val OTHER_ITEM = "77777777-7777-4777-8777-777777777777"
        const val OTHER_NAME = "Chifa Lin"
        const val WAIT_SECONDS = 20L
    }
}
