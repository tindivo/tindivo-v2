package com.tindivo.customer.feature.orders

import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tindivo.customer.R

/**
 * La ilustración de la tarjeta del seguimiento (tableros 6a–6g). Solo adorna: el título ya dice el estado.
 *
 * Cada archivo deja un margen distinto alrededor del dibujo. [top] y [bottom] dicen entre qué alturas está (0 a 1): con
 * eso el panel los enseña enteros y del mismo alto.
 */
internal enum class OrderArt(
    @param:DrawableRes val drawable: Int,
    val top: Float,
    val bottom: Float,
) {
    Waiting(R.drawable.img_seg_aceptacion, top = 0.137f, bottom = 0.867f),
    Preparing(R.drawable.img_seg_preparando, top = 0.121f, bottom = 0.922f),

    /** Recojo listo: la bolsa junto al local. La anterior traía un motorizado. */
    PickupReady(R.drawable.img_store_bolsa, top = 0.19f, bottom = 0.86f),
    OnTheWay(R.drawable.img_seg_camino, top = 0.152f, bottom = 0.891f),
    AtDoor(R.drawable.img_seg_llego, top = 0.086f, bottom = 0.961f),
    Delivered(R.drawable.img_seg_entregado, top = 0.156f, bottom = 0.93f),
}

/** El lado de la imagen con el que su dibujo mide [DRAWING_HEIGHT]. */
internal val OrderArt.side: Dp get() = DRAWING_HEIGHT / (bottom - top)

/** Cuánto se corre la imagen para que el dibujo, y no el archivo, quede centrado. */
internal val OrderArt.shift: Dp get() = side * (1 - top - bottom) / 2

/** Cancelado o desconocido no llevan dibujo: el aviso de texto basta y no se adorna una mala noticia. */
internal fun orderArtOf(
    headline: OrderHeadline,
    waitingForBusiness: Boolean,
    driverAtDoor: Boolean,
): OrderArt? {
    val hero = (headline as? OrderHeadline.Progress)?.hero ?: return null
    return when {
        hero == OrderHero.Unknown -> null
        waitingForBusiness -> OrderArt.Waiting
        else -> artOf(hero, driverAtDoor)
    }
}

private fun artOf(
    hero: OrderHero,
    driverAtDoor: Boolean,
): OrderArt? =
    when (hero) {
        OrderHero.Received,
        OrderHero.CallToConfirm,
        OrderHero.AwaitingAvailability,
        OrderHero.Accepted,
        -> OrderArt.Waiting

        OrderHero.PayNow,
        OrderHero.PaymentExpired,
        OrderHero.PaymentOnHold,
        OrderHero.VerifyingProof,
        OrderHero.PaymentVerified,
        OrderHero.Preparing,
        -> OrderArt.Preparing

        OrderHero.OnTheWay -> if (driverAtDoor) OrderArt.AtDoor else OrderArt.OnTheWay

        OrderHero.ReadyForPickup, OrderHero.PickedUp -> OrderArt.PickupReady

        OrderHero.Delivered -> OrderArt.Delivered

        OrderHero.Unknown -> null
    }

/** El panel crema con la ilustración centrada: el dibujo entero, con el mismo aire arriba y abajo en todos los estados. */
@Composable
internal fun OrderArtPanel(
    art: OrderArt,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier =
            modifier
                .fillMaxWidth()
                .height(PANEL_HEIGHT)
                .background(PanelCream)
                .clipToBounds(),
        contentAlignment = Alignment.Center,
    ) {
        // imageResource y no painterResource: solo decodifica el webp, sin el lector de vectores XML.
        Image(
            bitmap = ImageBitmap.imageResource(art.drawable),
            contentDescription = null,
            modifier = Modifier.offset(y = art.shift).requiredSize(art.side),
        )
    }
}

internal val PANEL_HEIGHT = 200.dp
internal val DRAWING_HEIGHT = 160.dp

/** El crema del fondo de las ilustraciones (#FEF5EB del tablero): así el borde del dibujo no se nota. */
private val PanelCream = Color(color = 0xFFFEF5EB)
