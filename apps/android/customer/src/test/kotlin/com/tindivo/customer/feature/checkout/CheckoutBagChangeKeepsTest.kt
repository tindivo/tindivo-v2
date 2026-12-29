package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.PayMethod
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import mockwebserver3.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Test

/** Lo que no se pierde cuando la bolsa pasa a otro negocio: lo que la persona eligió y el aviso de un pedido sin respuesta. */
@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutBagChangeKeepsTest : CheckoutBagChangeBase() {
    /** Elige la otra dirección y escribe el nombre y la nota, como quien corrige lo que venía puesto. */
    private fun TestScope.chooseAddressAndName(vm: CheckoutViewModel) {
        vm.selectAddress(ADDRESS_B)
        vm.setName("Ana Huamán")
        vm.setNote("Toca el timbre dos veces")
        settle()
    }

    private fun assertKeepsAddressAndName(vm: CheckoutViewModel) {
        val state = vm.state.value
        assertEquals(ADDRESS_B, state.selectedAddressId)
        assertEquals("Ana Huamán", state.name)
        assertEquals("Toca el timbre dos veces", state.note)
    }

    @Test
    fun `pasar a otro negocio conserva la direccion y el nombre elegidos`() =
        runTest(dispatcher) {
            fillCart()
            val vm = viewModel()
            settle()
            chooseAddressAndName(vm)

            changeBag(OTHER_BUSINESS)
            settle()
            assertIsOtherBusiness(vm)
            assertKeepsAddressAndName(vm)

            // Y también si por el medio la bolsa quedó vacía.
            goThrough(null, BUSINESS_ID)
            settle()
            assertEquals("Pollería Don Lucho", vm.state.value.businessName)
            assertKeepsAddressAndName(vm)
        }

    @Test
    fun `al pasar a otro negocio, si la direccion elegida ya no existe queda la predeterminada`() =
        runTest(dispatcher) {
            fillCart()
            val vm = viewModel()
            settle()
            chooseAddressAndName(vm)
            handlers["GET /customer/addresses"] = {
                val only = addressJson(ADDRESS_A, "Casa", "Jr. Lima 123", true)
                reply(200, """{"data":{"items":[$only]}}""")
            }

            changeBag(OTHER_BUSINESS)
            settle()

            assertEquals(ADDRESS_A, vm.state.value.selectedAddressId)
            assertEquals("Ana Huamán", vm.state.value.name)
        }

    private fun confirmGetting(
        answer: () -> MockResponse,
        changeWhileSending: Boolean,
        expected: CheckoutMessage,
    ) = runTest(dispatcher) {
        fillCart()
        val vm = viewModel()
        settle()
        handlers["POST /customer/orders"] = { answer() }
        if (changeWhileSending) {
            holding("POST /customer/orders", start = vm::confirm) { changeBag(OTHER_BUSINESS) }
        } else {
            vm.confirm()
            settle()
            changeBag(OTHER_BUSINESS)
            settle()
        }

        assertIsOtherBusiness(vm)
        assertEquals(expected, vm.state.value.message)
        assertEquals(cartStore.current()?.businessId, OTHER_BUSINESS)
    }

    private val serverDown = { reply(503, problem(503, "service_unavailable", "Algo salió mal.")) }

    @Test
    fun `un envio sin respuesta no se tapa si la bolsa paso a otro negocio mientras salia`() =
        confirmGetting(serverDown, changeWhileSending = true, expected = CheckoutMessage.StillProcessing)

    @Test
    fun `un envio sin respuesta no se tapa si la bolsa pasa despues a otro negocio`() =
        confirmGetting(serverDown, changeWhileSending = false, expected = CheckoutMessage.StillProcessing)

    @Test
    fun `un envio sin respuesta no se tapa si cambia la bolsa del mismo negocio y el pago elegido deja de valer`() =
        runTest(dispatcher) {
            fillCart()
            val vm = viewModel()
            settle()
            handlers["POST /customer/orders"] = { serverDown() }
            vm.confirm()
            settle()
            check(vm.state.value.pay == PayMethod.Yape)

            handlers["POST /customer/checkout/quote"] = { reply(200, quoteJson(cashAvailable = false)) }
            changeBag()
            settle()

            assertEquals(PayMethod.Prepaid, vm.state.value.pay)
            assertEquals(CheckoutMessage.StillProcessing, vm.state.value.message)
        }

    @Test
    fun `si la bolsa se vacia durante un envio que acaba en cuenta bloqueada, otra bolsa vuelve a cargar`() =
        runTest(dispatcher) {
            fillCart()
            val vm = viewModel()
            settle()
            handlers["POST /customer/orders"] = {
                reply(422, problem(422, "validation_error", "Por razones operativas.", "account_blocked"))
            }
            holding("POST /customer/orders", start = vm::confirm) { emptyBag() }
            assertEquals(CheckoutPhase.Blocked, vm.state.value.phase)

            changeBag(OTHER_BUSINESS)
            settle()

            assertIsOtherBusiness(vm)
        }

    @Test
    fun `un rechazo cierto del negocio anterior no se arrastra al nuevo`() =
        confirmGetting(
            { reply(422, problem(422, "validation_error", "No disponible.", reason = "business_unavailable")) },
            changeWhileSending = true,
            expected = CheckoutMessage.OptionsChanged,
        )
}
