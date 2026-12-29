package com.tindivo.customer.feature.orders

import android.graphics.BitmapFactory
import android.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

/** Qué ilustración lleva la tarjeta del seguimiento en cada estado (tableros 6a–6g) y que su dibujo se vea entero. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class OrderArtTest {
    private fun art(
        hero: OrderHero,
        waiting: Boolean = false,
        atDoor: Boolean = false,
    ) = orderArtOf(OrderHeadline.Progress(hero), waitingForBusiness = waiting, driverAtDoor = atDoor)

    @Test
    fun `mientras el negocio no acepta va la tienda esperando`() {
        assertEquals(OrderArt.Waiting, art(OrderHero.Received, waiting = true))
        assertEquals(OrderArt.Waiting, art(OrderHero.Preparing, waiting = true))
        assertEquals(OrderArt.Waiting, art(OrderHero.Received))
        assertEquals(OrderArt.Waiting, art(OrderHero.AwaitingAvailability))
    }

    @Test
    fun `con el pago en curso o preparando va la cocina`() {
        listOf(OrderHero.PayNow, OrderHero.VerifyingProof, OrderHero.PaymentVerified, OrderHero.Preparing)
            .forEach { assertEquals(it.name, OrderArt.Preparing, art(it)) }
    }

    @Test
    fun `en camino va la moto y en la puerta, la casa`() {
        assertEquals(OrderArt.OnTheWay, art(OrderHero.OnTheWay))
        assertEquals(OrderArt.AtDoor, art(OrderHero.OnTheWay, atDoor = true))
    }

    @Test
    fun `listo para recoger, entregado y lo que no se sabe`() {
        assertEquals(OrderArt.PickupReady, art(OrderHero.ReadyForPickup))
        assertEquals(OrderArt.Delivered, art(OrderHero.Delivered))
        assertNull(art(OrderHero.Unknown))
    }

    @Test
    fun `un pedido cancelado no lleva ilustración`() {
        val cancelled = OrderHeadline.Cancelled(CancelCopy.CustomerCancelled, alreadyPaid = false)
        assertNull(orderArtOf(cancelled, waitingForBusiness = false, driverAtDoor = false))
    }

    /** Entre qué alturas (0 a 1) hay dibujo: filas con algún punto que se aparta del crema del fondo. */
    private fun drawnRows(art: OrderArt): Pair<Float, Float> {
        val image = BitmapFactory.decodeResource(RuntimeEnvironment.getApplication().resources, art.drawable)
        val background = image.getPixel(image.width / 2, 1)

        fun differs(
            x: Int,
            y: Int,
        ): Boolean {
            val pixel = image.getPixel(x, y)
            return abs(Color.red(pixel) - Color.red(background)) +
                abs(Color.green(pixel) - Color.green(background)) +
                abs(Color.blue(pixel) - Color.blue(background)) > DRAWN_DIFFERENCE
        }
        val rows = (0 until image.height).filter { y -> (0 until image.width).any { x -> differs(x, y) } }
        return rows.first() / image.height.toFloat() to (rows.last() + 1) / image.height.toFloat()
    }

    @Test
    fun `cada dibujo cabe entero en el panel, con aire arriba y el mismo alto`() {
        for (art in OrderArt.entries) {
            val (top, bottom) = drawnRows(art)
            // Dónde cae el dibujo de verdad dentro del panel, en dp.
            val imageTop = (PANEL_HEIGHT - art.side) / 2 + art.shift
            val drawnTop = imageTop + art.side * top
            val drawnBottom = imageTop + art.side * bottom
            assertEquals("${art.name}: aire arriba", 20f, drawnTop.value, TOLERANCE_DP)
            assertEquals("${art.name}: alto", DRAWING_HEIGHT.value, (drawnBottom - drawnTop).value, TOLERANCE_DP)
            assertTrue("${art.name}: aire abajo", drawnBottom < PANEL_HEIGHT)
        }
    }

    private companion object {
        /** Suma de las diferencias de rojo, verde y azul: por debajo es el degradado del fondo o una sombra. */
        const val DRAWN_DIFFERENCE = 45

        const val TOLERANCE_DP = 6f
    }
}
