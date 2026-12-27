package com.tindivo.customer.feature.checkout

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.customer.R
import com.tindivo.customer.support.CustomerNameViewModel
import com.tindivo.customer.support.SupportViewModel
import com.tindivo.customer.support.accountErrorHelpLink
import com.tindivo.customer.support.openSafely
import com.tindivo.customer.support.orderHelpLink
import kotlinx.coroutines.delay

/** Más que un doble toque lento; menos que lo que se tarda en leer la pregunta. */
private const val DOUBLE_TAP_GUARD_MS = 700L

@Composable
internal fun LoadFailedView(
    actions: CheckoutActions,
    onRetry: () -> Unit,
) {
    CheckoutFrame(actions.onBack) {
        Text(stringResource(R.string.checkout_load_failed))
        BigButton(R.string.checkout_retry, onRetry)
    }
}

@Composable
internal fun ProfileRequiredView(
    actions: CheckoutActions,
    onComplete: () -> Unit,
) {
    CheckoutFrame(actions.onBack) {
        Text(stringResource(R.string.checkout_profile_title), style = MaterialTheme.typography.titleLarge)
        Text(stringResource(R.string.checkout_profile_message))
        BigButton(R.string.profile_complete, onComplete)
    }
}

@Composable
internal fun EmptyBagView(actions: CheckoutActions) {
    CheckoutFrame(actions.onBack) {
        Text(stringResource(R.string.cart_empty), style = MaterialTheme.typography.titleMedium)
        BigButton(R.string.cart_see_businesses, actions.onSeeBusinesses)
    }
}

/** Las pruebas de pantalla fijan aquí el nombre de la cuenta para no necesitar Hilt; en la app es `null` y se lee. */
internal val LocalAccountName = staticCompositionLocalOf<String?> { null }

/**
 * «Cuenta en pausa», o con [CheckoutUiState.blockedShortId] «Tienes un caso de pago pendiente» (PB-1: un pago rechazado
 * sin resolver). El bloqueo es del servidor; aquí solo se explica y se da la salida: abrir el pedido que bloquea
 * ([onFindOrder], CUS-CHK-019) y WhatsApp, con el mensaje de «Ayuda con este pedido», su número y la firma de la cuenta
 * (CUS-SUP-006): el nombre del checkout puede ser el de quien recibe.
 */
@Composable
internal fun BlockedView(
    state: CheckoutUiState,
    actions: CheckoutActions,
    onFindOrder: () -> Unit,
) {
    val paymentBlockShortId = state.blockedShortId
    val uriHandler = LocalUriHandler.current
    val number =
        LocalSupportNumber.current ?: hiltViewModel<SupportViewModel>().number.collectAsStateWithLifecycle().value
    val helpLink =
        if (paymentBlockShortId == null) {
            accountErrorHelpLink(number)
        } else {
            val customerName =
                LocalAccountName.current
                    ?: hiltViewModel<CustomerNameViewModel>().name.collectAsStateWithLifecycle().value
            // El negocio de ese pedido no se conoce aquí: el de la pantalla es el de la bolsa de ahora.
            orderHelpLink(number, paymentBlockShortId, businessName = null, customerName)
        }
    CheckoutFrame(actions.onBack) {
        if (paymentBlockShortId != null) {
            Text(stringResource(R.string.checkout_blocked_payment_title), style = MaterialTheme.typography.titleLarge)
            Text(stringResource(R.string.checkout_blocked_payment_message, paymentBlockShortId))
        } else {
            Text(stringResource(R.string.checkout_blocked_title), style = MaterialTheme.typography.titleLarge)
            Text(stringResource(R.string.checkout_blocked_message))
        }
        Text(stringResource(R.string.support_error_phrase))
        state.blockedDetail?.let { Text(it) }
        if (paymentBlockShortId == null) {
            BigButton(R.string.checkout_blocked_whatsapp) { uriHandler.openSafely(helpLink) }
        } else {
            val searching = state.blockingOrder == BlockingOrder.Searching
            Button(
                onClick = onFindOrder,
                enabled = !searching,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            ) {
                Text(
                    if (searching) {
                        stringResource(R.string.checkout_blocked_finding_order)
                    } else {
                        stringResource(R.string.checkout_blocked_see_order, paymentBlockShortId)
                    },
                )
            }
            OutlinedButton(
                onClick = { uriHandler.openSafely(helpLink) },
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            ) {
                Text(stringResource(R.string.checkout_blocked_whatsapp))
            }
        }
        TextButton(onClick = actions.onSeeBusinesses, modifier = Modifier.heightIn(min = 48.dp)) {
            Text(stringResource(R.string.checkout_blocked_home))
        }
    }
}

/**
 * No consta si el pedido anterior llegó, o consta que sí y sigue en curso ([CheckoutUiState.earlierOrderArrived])
 * pero no es el de esta bolsa: entonces se dice y se pregunta si quiere otro (Jesús, 2026-12-27). Si consta, «Ya revisé»
 * va activo desde el principio; si no, solo después de abrir «Mis pedidos», para no repetir un pedido sin saberlo.
 *
 * Esta vista aparece sola tras «Confirmar pedido»: con «Ya revisé» activo de entrada, los toques de los primeros
 * [DOUBLE_TAP_GUARD_MS] no cuentan, para que un doble toque no haga otro pedido. El botón no se ve apagado.
 */
@Composable
internal fun ReconcileView(
    state: CheckoutUiState,
    actions: CheckoutActions,
    form: CheckoutFormActions,
) {
    // Quien vuelve de «Mis pedidos» no viene de tocar «Confirmar pedido»: su primer toque cuenta.
    var takesTaps by remember { mutableStateOf(state.reconcileSeen) }
    LaunchedEffect(Unit) {
        delay(DOUBLE_TAP_GUARD_MS)
        takesTaps = true
    }
    CheckoutFrame(actions.onBack) {
        if (state.earlierOrderArrived) {
            Text(stringResource(R.string.checkout_reconcile_arrived), style = MaterialTheme.typography.titleLarge)
        } else {
            Text(stringResource(R.string.checkout_reconcile_title), style = MaterialTheme.typography.titleLarge)
            Text(stringResource(R.string.checkout_reconcile_message))
        }
        state.message?.let { Text(text = it.text(), color = MaterialTheme.colorScheme.error) }
        OutlinedButton(
            onClick = {
                form.onOrdersOpened()
                actions.onOpenOrders()
            },
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        ) {
            Text(stringResource(R.string.checkout_reconcile_orders))
        }
        Button(
            onClick = { if (takesTaps) form.onAcknowledge() },
            enabled = state.canOrderAnother,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        ) {
            Text(stringResource(R.string.checkout_reconcile_continue))
        }
    }
}

@Composable
private fun BigButton(
    @StringRes textRes: Int,
    onClick: () -> Unit,
) {
    Button(onClick = onClick, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
        Text(stringResource(textRes))
    }
}
