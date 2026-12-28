package com.tindivo.customer.feature.checkout

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import mockwebserver3.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Lo que se enseña, los datos del negocio, la cotización y el envío salen de la misma bolsa (C1C-001), aunque la bolsa
 * cambie, una o varias veces, mientras el checkout carga, con el formulario abierto o al enviar.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutBagChangeTest : CheckoutBagChangeBase() {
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

    private fun repeatedWhileLoading(
        vararg steps: String?,
        check: suspend TestScope.(CheckoutViewModel) -> Unit,
    ) = runTest(dispatcher) {
        fillCart()
        lateinit var vm: CheckoutViewModel
        holding("GET /customer/profile", start = { vm = viewModel() }) { goThrough(*steps) }
        check(vm)
    }

    private fun repeatedWithTheFormOpen(
        vararg steps: String?,
        check: suspend TestScope.(CheckoutViewModel) -> Unit,
    ) = runTest(dispatcher) {
        fillCart()
        val vm = viewModel()
        settle()
        check(vm.state.value.phase == CheckoutPhase.Form)
        goThrough(*steps)
        settle()
        check(vm)
    }

    private fun assertIsEmpty(vm: CheckoutViewModel) {
        assertEquals(CheckoutPhase.EmptyBag, vm.state.value.phase)
        assertTrue(
            vm.state.value.lines
                .isEmpty(),
        )
        assertTrue(sent("POST", "/customer/orders").isEmpty())
    }

    @Test
    fun `mientras carga, A B A B termina en B`() =
        repeatedWhileLoading(OTHER_BUSINESS, BUSINESS_ID, OTHER_BUSINESS) { vm ->
            assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }

    @Test
    fun `mientras carga, A vacia B termina en B`() =
        repeatedWhileLoading(null, OTHER_BUSINESS) { vm ->
            assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }

    @Test
    fun `mientras carga, A B vacia termina sin bolsa`() =
        repeatedWhileLoading(OTHER_BUSINESS, null) { vm -> assertIsEmpty(vm) }

    @Test
    fun `con el formulario abierto, A B A B termina en B`() =
        repeatedWithTheFormOpen(OTHER_BUSINESS, BUSINESS_ID, OTHER_BUSINESS) { vm ->
            assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }

    @Test
    fun `con el formulario abierto, A vacia B termina en B`() =
        repeatedWithTheFormOpen(null, OTHER_BUSINESS) { vm ->
            assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }

    @Test
    fun `con el formulario abierto, A B vacia termina sin bolsa`() =
        repeatedWithTheFormOpen(OTHER_BUSINESS, null) { vm -> assertIsEmpty(vm) }

    private fun repeatedWhileConfirming(
        vararg steps: String?,
        check: suspend TestScope.(CheckoutViewModel) -> Unit,
    ) = runTest(dispatcher) {
        fillCart()
        val vm = viewModel()
        settle()
        holding("POST /customer/checkout/quote", start = vm::confirm) { goThrough(*steps) }
        assertTrue(sent("POST", "/customer/orders").isEmpty())
        assertFalse(vm.state.value.sending)
        check(vm)
    }

    @Test
    fun `al confirmar, A B A B avisa y termina en B`() =
        repeatedWhileConfirming(OTHER_BUSINESS, BUSINESS_ID, OTHER_BUSINESS) { vm ->
            assertEquals(CheckoutMessage.OptionsChanged, vm.state.value.message)
            assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }

    @Test
    fun `al confirmar, A vacia B avisa y termina en B`() =
        repeatedWhileConfirming(null, OTHER_BUSINESS) { vm ->
            assertEquals(CheckoutMessage.OptionsChanged, vm.state.value.message)
            assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }

    @Test
    fun `al confirmar, A B vacia termina sin bolsa, y otra bolsa se vuelve a cargar`() =
        repeatedWhileConfirming(OTHER_BUSINESS, null) { vm ->
            assertIsEmpty(vm)
            changeBag(OTHER_BUSINESS)
            settle()
            assertIsOtherBusiness(vm)
            assertShowsQuotesAndSendsTheNewBag(vm, OTHER_BUSINESS)
        }
}
