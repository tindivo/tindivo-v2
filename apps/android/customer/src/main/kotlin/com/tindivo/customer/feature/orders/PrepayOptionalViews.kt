package com.tindivo.customer.feature.orders

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import com.tindivo.core.designsystem.TindivoTextButton
import com.tindivo.customer.R

/**
 * El contenido de la tarjeta de pago único (captura opcional, CUS-PAY-014): sin plazo ni «confirmó tu pedido». Lo que se
 * ve lo manda `prepay-info`: pago confirmado, captura en revisión, o la cuenta con el selector. «Pagaré al motorizado al
 * llegar» es solo una elección de pantalla (no llama a la API): oculta el selector hasta que se deshace.
 */
@Composable
internal fun OptionalContent(
    state: PrepayUiState,
    details: PrepayDetails,
    amount: String,
    actions: PrepayActions,
) {
    if (details.paymentConfirmed) {
        PaymentVerifiedNotice()
        return
    }
    if (details.proofInReview || state.send is SendState.Sent) {
        SentNotice()
        return
    }
    if (details.lastTry) LastTryNotice()
    PrepayPayeeCard(amount = amount, payee = details.payee)
    if (!details.canUpload) {
        Text(text = stringResource(R.string.prepay_pay_at_door_only), style = MaterialTheme.typography.bodyLarge)
    }
    if (state.showsProofPicker) OptionalProof(state = state, actions = actions, use = ProofPickerUse.Step)
}

/**
 * Sin cuenta a la que pagar ([PrepayUiState.payeeMissing]) no se manda transferir: se dice que espere y que siempre puede
 * pagarle al motorizado. La tarjeta sigue preguntando y enseña cómo pagar cuando el servidor lo mande. Quien ya transfirió
 * sube su captura, si el servidor la admite, o escribe.
 */
@Composable
internal fun PayeeMissing(
    state: PrepayUiState,
    actions: PrepayActions,
) {
    val details = (state.info as? PrepayInfoState.Ready)?.details ?: return
    HoldNotice(
        title = R.string.prepay_unknown_title,
        body = if (details.canUpload) R.string.prepay_no_account else R.string.prepay_pay_at_door_only,
    )
    if (details.lastTry) LastTryNotice()
    if (state.showsProofPicker) OptionalProof(state = state, actions = actions, use = ProofPickerUse.AlreadyPaid)
}

/** La captura opcional, o «Pagaré al motorizado al llegar», que la esconde hasta que se deshace. */
@Composable
private fun OptionalProof(
    state: PrepayUiState,
    actions: PrepayActions,
    use: ProofPickerUse,
) {
    var atDoor by rememberSaveable { mutableStateOf(false) }
    if (atDoor) {
        Text(text = stringResource(R.string.prepay_pay_at_door_chosen), style = MaterialTheme.typography.bodyLarge)
        TindivoTextButton(text = stringResource(R.string.prepay_upload), onClick = { atDoor = false })
    } else {
        ProofPicker(state = state, actions = actions, use = use)
        TindivoTextButton(text = stringResource(R.string.prepay_pay_at_door), onClick = { atDoor = true })
    }
}
