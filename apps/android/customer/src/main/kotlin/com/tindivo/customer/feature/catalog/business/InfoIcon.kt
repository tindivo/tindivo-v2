package com.tindivo.customer.feature.catalog.business

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

private const val ICON_SIZE = 24f

/**
 * «i» de información (Material Icons «info outline», Apache 2.0). Dibujada en código como el resto de los iconos de la
 * app (ver `TindivoIcons`: nada de librería de iconos ni de vectores XML). Solo la usa la hoja de información del
 * negocio; si otra pantalla la necesita, sube a `TindivoIcons`.
 */
internal val InfoOutline: ImageVector by lazy {
    ImageVector
        .Builder(
            name = "InfoOutline",
            defaultWidth = ICON_SIZE.dp,
            defaultHeight = ICON_SIZE.dp,
            viewportWidth = ICON_SIZE,
            viewportHeight = ICON_SIZE,
        ).addPath(
            pathData =
                addPathNodes(
                    "M11,7h2v2h-2zM11,11h2v6h-2zM12,2C6.48,2 2,6.48 2,12s4.48,10 10,10 10,-4.48 10,-10S17.52,2 12,2z" +
                        "M12,20c-4.41,0 -8,-3.59 -8,-8s3.59,-8 8,-8 8,3.59 8,8 -3.59,8 -8,8z",
                ),
            fill = SolidColor(Color.Black),
        ).build()
}
