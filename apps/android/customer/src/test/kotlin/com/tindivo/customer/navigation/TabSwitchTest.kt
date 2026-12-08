package com.tindivo.customer.navigation

import com.tindivo.customer.config.COURIER_IN_LAUNCH
import com.tindivo.customer.feature.catalog.business.BusinessRoute
import com.tindivo.customer.feature.courier.CourierHomeRoute
import com.tindivo.customer.feature.orders.OrdersRoute
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Entre pestañas no se anima (el fundido de 700 ms por defecto superponía dos pantallas). */
class TabSwitchTest {
    private val home = CatalogHomeRoute::class.qualifiedName
    private val orders = OrdersRoute::class.qualifiedName
    private val business = BusinessRoute::class.qualifiedName + "/{id}"

    @Test
    fun `de una pestana a otra es cambio de pestana`() {
        assertTrue(isTabSwitch(home, orders))
    }

    @Test
    fun `la misma pestana o un destino interior no lo son`() {
        assertFalse(isTabSwitch(home, home))
        assertFalse(isTabSwitch(home, business))
        assertFalse(isTabSwitch(business, home))
        assertFalse(isTabSwitch(null, home))
    }

    @Test
    fun `la ruta de Entregas con listOnly tiene el mismo patron, asi que entrar a ella sin animar es inocuo`() {
        val courier = CourierHomeRoute::class.qualifiedName + "?listOnly={listOnly}"
        assertTrue(isTabSwitch(home, courier, courierInLaunch = true))
        assertFalse(isTabSwitch(courier, courier, courierInLaunch = true))
    }

    @Test
    fun `con Entregas fuera del lanzamiento su ruta no es una pestana y no hay cambio que evitar`() {
        val courier = CourierHomeRoute::class.qualifiedName + "?listOnly={listOnly}"
        assertEquals(COURIER_IN_LAUNCH, isTabSwitch(home, courier))
        assertFalse(isTabSwitch(home, courier, courierInLaunch = false))
    }
}
