package com.tindivo.customer.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.tindivo.customer.R

/**
 * «Cerrado · abre hoy a las 19:00», igual en la carta del negocio y en la bolsa. [opensAt] es `null` si no se sabe
 * cuándo abre (sin próxima apertura, o hoy todavía no confirmó): entonces «Cerrado ahora», sin inventar una hora.
 * [daysAhead]: 0 = hoy, 1 = mañana; más allá se nombra [opensDay] («sáb»).
 */
@Composable
internal fun closedUntilText(
    opensAt: String?,
    daysAhead: Int,
    opensDay: String?,
): String =
    when {
        opensAt == null -> stringResource(R.string.business_closed_title)
        daysAhead == 0 -> stringResource(R.string.business_pill_opens_today, opensAt)
        daysAhead == 1 -> stringResource(R.string.business_pill_opens_tomorrow, opensAt)
        else -> stringResource(R.string.business_pill_opens_day, opensDay.orEmpty(), opensAt)
    }
