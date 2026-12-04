package com.tindivo.customer.feature.orders

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.customer.feature.cart.CartSerializer
import com.tindivo.customer.feature.cart.CartSnapshot
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.UUID

/**
 * Un toque en «Volver a pedir» ANTES de que el ViewModel lea la cuenta deja un `Failed` sellado para el invitado. La
 * persona con sesión no lo ve, y tampoco debe bloquearle el botón: el bloqueo mira solo lo que está abierto para ella.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ReorderTapTest : OrdersHarness() {
    @get:Rule
    val folder = TemporaryFolder()

    private val main = StandardTestDispatcher()
    private val orderId = UUID.fromString("5b2a737a-018f-4c2d-9a11-6f0d3c1e8a01")

    @Test
    fun `un toque antes de leer la cuenta no bloquea el siguiente toque de la persona con sesion`() {
        Dispatchers.setMain(main)
        runTest(main) {
            val cart =
                CartStore(
                    testDataStore(
                        serializer = CartSerializer,
                        corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                        scope = CoroutineScope(dispatcher),
                        produceFile = { File(folder.root, "tindivo_cart.json") },
                    ),
                    store.state,
                )
            val viewModel = ReorderViewModel(repository(), store, cart)

            // La cuenta aún no se leyó (el colector no corrió): el toque sella un Failed para el invitado.
            viewModel.reorder(orderId)
            runCurrent()
            assertNull("La persona con sesión no ve el Failed del invitado", viewModel.outcome.value)
            assertEquals(0, server.requestCount)

            server.enqueue(response(404, NOT_FOUND))
            viewModel.reorder(orderId)
            runCurrent()

            assertEquals("El segundo toque sí pide el pedido", 1, server.requestCount)
        }
    }

    private companion object {
        const val NOT_FOUND =
            """{"type":"about:blank","title":"Not Found","status":404,"detail":"order_not_found","code":"not_found"}"""
    }
}
