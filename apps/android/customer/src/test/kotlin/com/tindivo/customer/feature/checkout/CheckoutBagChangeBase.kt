package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.cart.CartLine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import java.math.BigDecimal
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Un checkout al que le cambian la bolsa por otra de igual total. La respuesta que haga falta se retiene en el servidor (la
 * red va por hilos reales de [ControlledIo]); no hay esperas por tiempo.
 */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class CheckoutBagChangeBase : CheckoutHarness() {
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

    protected fun TestScope.settle() {
        do {
            advanceUntilIdle()
        } while (io.awaitIdle())
    }

    /** Hace [start], retiene la respuesta de [route] en el servidor, corre [whileHeld] y la suelta. */
    protected suspend fun TestScope.holding(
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
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS)
        do {
            runCurrent()
            check(System.nanoTime() < deadline) { "la petición no salió" }
        } while (!reached.await(STEP_MILLIS, TimeUnit.MILLISECONDS))
        whileHeld()
        release.countDown()
        settle()
    }

    /** La bolsa pasa a ser de otro plato con el mismo precio y la misma cantidad: el total no delata el cambio. */
    protected suspend fun TestScope.changeBag(businessId: String = BUSINESS_ID) {
        val name = if (businessId == BUSINESS_ID) "Pollería Don Lucho" else OTHER_NAME
        cartStore.replace(
            businessId,
            name,
            CartLine(OTHER_ITEM, "Lomo saltado", BigDecimal("12.50"), emptyList(), null, 2, null),
        )
        advanceUntilIdle()
    }

    protected fun assertIsOtherBusiness(vm: CheckoutViewModel) {
        val state = vm.state.value
        assertEquals(CheckoutPhase.Form, state.phase)
        assertEquals(OTHER_NAME, state.businessName)
        assertEquals(10, state.etaMin)
        assertFalse(state.acceptsPickup)
    }

    protected suspend fun TestScope.emptyBag() {
        assertTrue(cartStore.clearIf { true })
        advanceUntilIdle()
    }

    /** Cambia la bolsa a cada negocio de [steps], en orden; `null` la vacía. */
    protected suspend fun TestScope.goThrough(vararg steps: String?) {
        for (step in steps) {
            when (step) {
                null -> emptyBag()
                BUSINESS_ID -> fillCart()
                else -> changeBag(step)
            }
        }
    }

    protected companion object {
        const val OTHER_BUSINESS = "7a7a7a7a-6d3c-4a7b-9e10-1a2b3c4d5e6f"
        const val OTHER_ITEM = "77777777-7777-4777-8777-777777777777"
        const val OTHER_NAME = "Chifa Lin"
        const val WAIT_SECONDS = 20L
        const val STEP_MILLIS = 5L
    }
}
