package com.tindivo.customer.feature.catalog.home

import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.R

private val BANNER_MIN_HEIGHT = 96.dp
private val ART_WIDTH = 96.dp
private val ART_OVERHANG = 8.dp
private val PILL_HEIGHT = 28.dp

/**
 * LA ÚNICA PUERTA PARA LA ILUSTRACIÓN. `null` = el banner se arma sin imagen y el texto ocupa todo el ancho. Cuando
 * llegue `img_banner_comida.webp` (solo la ilustración, fondo transparente, sin texto dentro, menos de 80 KB), basta
 * poner aquí `R.drawable.img_banner_comida`.
 */
@DrawableRes
internal val FOOD_BANNER_ART: Int? = null

/**
 * El banner de comida del Inicio, en el lugar del de Entregas mientras Entregas esté fuera del lanzamiento. Misma
 * geometría que [CourierEntryCard]. Toda la tarjeta es un botón: [onClick] lleva a «Restaurantes», que está justo debajo.
 */
@Composable
internal fun FoodBanner(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    @DrawableRes art: Int? = FOOD_BANNER_ART,
) {
    val shape = MaterialTheme.shapes.large
    Box(
        modifier =
            modifier
                .shadow(
                    elevation = 10.dp,
                    shape = shape,
                    ambientColor = TindivoColors.shadow.copy(alpha = 0.10f),
                    spotColor = TindivoColors.brand.copy(alpha = 0.55f),
                ).clip(shape)
                .background(
                    Brush.linearGradient(TindivoColors.gradientUnderText, start = Offset.Zero, end = Offset.Infinite),
                ).clickable(onClick = onClick, role = Role.Button),
    ) {
        if (art != null) {
            // Decorativa: el título ya dice de qué va el banner.
            Image(
                painter = painterResource(art),
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.align(Alignment.CenterEnd).offset(x = ART_OVERHANG).width(ART_WIDTH),
            )
        }
        Column(
            modifier =
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = BANNER_MIN_HEIGHT)
                    .padding(horizontal = TindivoSpacing.screen, vertical = 12.dp)
                    .padding(end = if (art != null) ART_WIDTH - ART_OVERHANG else 0.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            Text(
                text = stringResource(R.string.home_food_title),
                style = MaterialTheme.typography.titleLarge,
                color = Color.White,
            )
            Text(
                text = stringResource(R.string.home_food_tagline),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = Color.White,
            )
            Row(
                modifier =
                    Modifier
                        .padding(top = 6.dp)
                        .heightIn(min = PILL_HEIGHT)
                        .background(Color.White, CircleShape)
                        .padding(start = 12.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = stringResource(R.string.home_food_cta),
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                    color = TindivoColors.brandText,
                )
                Icon(
                    imageVector = TindivoIcons.ArrowForward,
                    contentDescription = null,
                    tint = TindivoColors.brandText,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF7F8FA)
@Composable
private fun FoodBannerPreview() {
    TindivoTheme { FoodBanner(onClick = {}) }
}
