package com.tindivo.customer.feature.catalog.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ServiceCardsTest {
    @Test
    fun `CA1_2 con Entregas y Store fuera del lanzamiento el Inicio no tiene tarjetas de servicio`() {
        assertTrue(serviceCards(storeInLaunch = false, courierInLaunch = false).isEmpty())
        assertTrue(serviceCards().isEmpty())
    }

    @Test
    fun `CA1_2 con Entregas en el lanzamiento la tarjeta vuelve`() {
        assertEquals(listOf(ServiceCard.Courier), serviceCards(courierInLaunch = true))
    }

    @Test
    fun `CA-CAT-05 con Store en el lanzamiento la tarjeta vuelve despues de Entregas`() {
        assertEquals(
            listOf(ServiceCard.Courier, ServiceCard.Store),
            serviceCards(storeInLaunch = true, courierInLaunch = true),
        )
        assertEquals(listOf(ServiceCard.Store), serviceCards(storeInLaunch = true, courierInLaunch = false))
    }
}
