package com.tindivo.customer.feature.orders

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import com.tindivo.core.designsystem.TindivoAmountRow
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoItemRow
import com.tindivo.core.designsystem.TindivoRow
import com.tindivo.core.designsystem.TindivoRowDivider
import com.tindivo.core.designsystem.TindivoRowSupport
import com.tindivo.core.designsystem.TindivoRowTitle
import com.tindivo.core.designsystem.TindivoSectionTitle
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.customer.R
import com.tindivo.customer.feature.PayArt
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.feature.payTitle

/**
 * El resumen del pedido, por sentido y con la misma forma que el checkout: qué pediste, cuánto es y cómo pagas, y a dónde
 * va. Los importes van tal como los mandó la API, sin sumar nada.
 */
@Composable
internal fun OrderSummary(order: OrderDetailUi) {
    Column(verticalArrangement = Arrangement.spacedBy(TindivoSpacing.section)) {
        SummarySection(stringResource(R.string.order_title)) { OrderLines(order.lines) }
        SummarySection(stringResource(R.string.order_payment_title)) { OrderPayment(order) }
        val hasPlace = order.isPickup || order.address != null || order.reference != null
        if (!hasPlace && order.customerNotes == null) return@Column
        SummarySection(
            stringResource(if (order.isPickup) R.string.checkout_method_pickup else R.string.checkout_delivery_title),
        ) { OrderDelivery(order) }
    }
}

@Composable
private fun SummarySection(
    title: String,
    content: @Composable () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item)) {
        TindivoSectionTitle(title)
        TindivoCard(modifier = Modifier.fillMaxWidth()) { content() }
    }
}

@Composable
private fun OrderLines(lines: List<OrderLineUi>) {
    Column(
        modifier = Modifier.padding(TindivoSpacing.screen),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.screen),
    ) {
        lines.forEach { line ->
            val options =
                line.options.map { option ->
                    option.extra?.let { stringResource(R.string.order_option_extra, option.name, it) } ?: option.name
                }
            TindivoItemRow(
                quantity = line.quantity,
                name = line.name,
                amount = line.lineTotal,
                details = options + listOfNotNull(line.note?.let { stringResource(R.string.cart_line_note, it) }),
            )
        }
    }
}

/**
 * El subtotal, el envío, el total y, debajo, con qué se paga. Un pedido de recojo no tiene envío: con el total basta.
 * Mientras se espera al local el método ya va en la tarjeta del estado ([awaitsBusiness]) y aquí no se repite.
 */
@Composable
private fun OrderPayment(order: OrderDetailUi) {
    Column(
        modifier = Modifier.padding(TindivoSpacing.screen),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.tight),
    ) {
        if (!order.isPickup) {
            order.subtotal?.let { TindivoAmountRow(stringResource(R.string.order_subtotal), it) }
            TindivoAmountRow(stringResource(R.string.order_delivery_fee), order.deliveryFee)
        }
        TindivoAmountRow(
            label = stringResource(if (order.totalPaid) R.string.order_total_paid else R.string.order_total),
            amount = order.total,
            total = true,
        )
    }
    order.payMethod?.takeUnless { order.awaitsBusiness }?.let { method ->
        TindivoRowDivider()
        PayMethodRow(method = method, cash = order.cash)
    }
}

/** El método elegido, con su dibujo y, en efectivo, con cuánto paga y su vuelto. [amount] es el total del servidor. */
@Composable
internal fun PayMethodRow(
    method: PayMethod,
    cash: CashPaymentUi?,
    amount: String? = null,
) {
    TindivoRow(
        modifier = Modifier.semantics(mergeDescendants = true) {},
        leading = { PayArt(method) },
        trailing = amount?.let { { TindivoRowTitle(it) } },
    ) {
        TindivoRowTitle(payTitle(method))
        TindivoRowSupport(cash?.detail() ?: stringResource(R.string.order_payment_method))
    }
}

@Composable
private fun CashPaymentUi.detail(): String =
    when (val change = change) {
        is CashChange.Amount -> stringResource(R.string.order_cash_change, paysWith, change.text)
        CashChange.Exact -> stringResource(R.string.order_cash_exact, paysWith)
    }.replace("S/ ", "S/\u00A0").replace("vuelto ", "vuelto\u00A0")

/** A dónde va, con su referencia, o dónde se recoge; y la nota del cliente. */
@Composable
private fun OrderDelivery(order: OrderDetailUi) {
    if (order.isPickup) {
        TindivoRow(icon = TindivoIcons.Storefront) {
            TindivoRowTitle(order.businessName ?: stringResource(R.string.order_business_fallback))
            TindivoRowSupport(stringResource(R.string.checkout_pickup_at))
        }
    } else {
        (order.address ?: order.reference)?.let { place ->
            TindivoRow(icon = TindivoIcons.Place) {
                TindivoRowTitle(place)
                order.reference?.takeIf { it != place }?.let { TindivoRowSupport(it) }
            }
        }
    }
    order.customerNotes?.let {
        if (order.isPickup || order.address != null || order.reference != null) TindivoRowDivider()
        TindivoRow(icon = TindivoIcons.Chat) {
            Text(text = it, style = MaterialTheme.typography.bodyLarge)
            TindivoRowSupport(stringResource(R.string.order_customer_note))
        }
    }
}
