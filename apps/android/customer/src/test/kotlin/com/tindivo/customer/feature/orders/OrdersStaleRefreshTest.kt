package com.tindivo.customer.feature.orders

import com.tindivo.customer.feature.MutableClock
import com.tindivo.customer.feature.STALE_AFTER
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.UUID

/** Al volver a la pestaña «Pedidos» solo se recarga si lo cargado es viejo; la primera entrada no carga dos veces. */
@OptIn(ExperimentalCoroutinesApi::class)
class OrdersStaleRefreshTest : OrdersHarness() {
    @Test
    fun `recien cargado no vuelve a pedir`() =
        runTest {
            server.enqueue(response(200, pageJson(ids(1), next = null)))
            val clock = MutableClock()
            val viewModel = viewModel(clock = clock)
            viewModel.settled()

            clock.advance(STALE_AFTER.minusSeconds(1))
            viewModel.refreshIfStale()

            assertEquals(1, server.requestCount)
        }

    @Test
    fun `pasado el limite recarga en silencio y conserva la lista`() =
        runTest {
            server.enqueue(response(200, pageJson(ids(1, 2), next = null)))
            server.enqueue(response(200, pageJson(ids(3), next = null)))
            val clock = MutableClock()
            val viewModel = viewModel(clock = clock)
            viewModel.settled()

            clock.advance(STALE_AFTER)
            viewModel.refreshIfStale()

            assertEquals(2, server.requestCount)
            assertEquals(1, (viewModel.state.value as OrdersUiState.Loaded).items.size)
        }

    @Test
    fun `si ya pagino recarga la primera pagina y la mezcla sin duplicar ni perder las demas`() =
        runTest {
            server.enqueue(response(200, pageJson(ids(1), next = "c2")))
            server.enqueue(response(200, pageJson(ids(2), next = null)))
            // La recarga trae un pedido nuevo (3) y el 1 con datos al día.
            server.enqueue(response(200, pageJson(ids(3, 1), next = "c2")))
            val clock = MutableClock()
            val viewModel = viewModel(clock = clock)
            viewModel.settled()
            viewModel.loadMore()

            clock.advance(STALE_AFTER)
            viewModel.refreshIfStale()

            assertEquals(3, server.requestCount)
            val loaded = viewModel.state.first { it is OrdersUiState.Loaded && !it.refreshing } as OrdersUiState.Loaded
            assertEquals(ids(3, 1, 2).map(UUID::fromString), loaded.items.map { it.id })
            assertEquals(false, loaded.canLoadMore)
        }
}
