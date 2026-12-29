package com.tindivo.customer.feature.checkout

import com.tindivo.customer.feature.PayMethod

/** Lo que el formulario del checkout le pide al [CheckoutViewModel]. En las pruebas de pantalla se arma a mano. */
class CheckoutFormActions(
    val onSetMethod: (DeliveryChoice) -> Unit,
    val onSelectAddress: (String) -> Unit,
    val onName: (String) -> Unit,
    val onNote: (String) -> Unit,
    val onSelectPay: (PayMethod) -> Unit,
    val onSelectCash: (CashChoice) -> Unit,
    val onRetryQuote: () -> Unit,
    val onRetryLoad: () -> Unit,
    val onConfirm: () -> Unit,
    val onOrdersOpened: () -> Unit,
    val onAcknowledge: () -> Unit,
    val sheets: CheckoutSheetActions,
    /** «Ver el pedido #…» del bloqueo por pago: busca el pedido que bloquea. */
    val onFindBlockingOrder: () -> Unit = {},
    /** La pantalla ya fue al pedido encontrado (o a «Mis pedidos»): al volver no se va otra vez sola. */
    val onBlockingOrderHandled: () -> Unit = {},
) {
    companion object {
        fun of(viewModel: CheckoutViewModel) =
            CheckoutFormActions(
                onSetMethod = viewModel::setMethod,
                onSelectAddress = viewModel::selectAddress,
                onName = viewModel::setName,
                onNote = viewModel::setNote,
                onSelectPay = viewModel::selectPay,
                onSelectCash = viewModel::selectCash,
                onRetryQuote = viewModel::retryQuote,
                onRetryLoad = viewModel::retryLoad,
                onConfirm = viewModel::confirm,
                onOrdersOpened = viewModel::ordersOpened,
                onAcknowledge = viewModel::acknowledgeAndRetry,
                sheets = CheckoutSheetActions.of(viewModel),
                onFindBlockingOrder = viewModel::findBlockingOrder,
                onBlockingOrderHandled = viewModel::blockingOrderHandled,
            )
    }
}

/** Abrir y cerrar las hojas del checkout, y lo que cada una devuelve al terminar. */
class CheckoutSheetActions(
    val onOpen: (CheckoutSheet) -> Unit,
    val onClose: () -> Unit,
    val onPickAddress: (String) -> Unit,
    val onAddressSaved: (String) -> Unit,
    val onAddressDeleted: () -> Unit,
    val onPhoneVerified: () -> Unit,
    val onNameSaved: (String) -> Unit = {},
    val onProfileCompleted: () -> Unit,
    val onGpsRetry: () -> Unit = {},
    val onGpsPrepay: () -> Unit = {},
    val onGpsContinue: () -> Unit = {},
) {
    companion object {
        fun of(viewModel: CheckoutViewModel) =
            CheckoutSheetActions(
                onOpen = viewModel::openSheet,
                onClose = viewModel::closeSheet,
                onPickAddress = viewModel::pickAddress,
                onAddressSaved = viewModel::onAddressSaved,
                onAddressDeleted = viewModel::onAddressDeleted,
                onPhoneVerified = viewModel::onPhoneVerified,
                onNameSaved = viewModel::onNameSaved,
                onProfileCompleted = viewModel::onProfileCompleted,
                onGpsRetry = viewModel::gpsRetry,
                onGpsPrepay = viewModel::gpsPrepay,
                onGpsContinue = viewModel::gpsContinue,
            )
    }
}
