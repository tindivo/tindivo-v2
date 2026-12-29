package com.tindivo.customer.feature.orders

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import com.tindivo.core.designsystem.TindivoSecondaryButton
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.core.network.AppError
import com.tindivo.customer.R

@Composable
internal fun OrdersLoading() {
    val description = stringResource(R.string.orders_loading)
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(modifier = Modifier.semantics { contentDescription = description })
    }
}

@StringRes
internal fun AppError.messageRes(): Int =
    if (this is AppError.Network) R.string.error_network else R.string.error_generic

/** El mensaje de error y, si [onRetry] no es `null`, el botón para volver a intentar. */
@Composable
internal fun OrdersFailure(
    error: AppError,
    onRetry: (() -> Unit)?,
) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(vertical = TindivoSpacing.section),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.screen),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = stringResource(error.messageRes()),
            style = MaterialTheme.typography.bodyLarge,
            textAlign = TextAlign.Center,
        )
        if (onRetry != null) TindivoSecondaryButton(text = stringResource(R.string.orders_retry), onClick = onRetry)
    }
}

/** Hace cuánto se hizo un pedido, con los tramos de la web. */
@Composable
internal fun relativeDateText(date: RelativeDate): String =
    when (date) {
        RelativeDate.JustNow -> stringResource(R.string.order_ago_now)
        is RelativeDate.Minutes -> stringResource(R.string.order_ago_minutes, date.value)
        is RelativeDate.Hours -> stringResource(R.string.order_ago_hours, date.value)
        RelativeDate.Yesterday -> stringResource(R.string.order_ago_yesterday)
        is RelativeDate.Days -> pluralStringResource(R.plurals.order_ago_days, date.value.toInt(), date.value)
        is RelativeDate.OnDate -> shortDateText(date.date)
    }
