package com.tindivo.customer.feature.orders

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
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
    door: DoorChoice,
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
    // Sin cuenta, o sin poder subir la captura, PrepaySection no llega aquí ([PrepayUiState.holdsTransfer]).
    details.payee?.let { PrepayPayeeCard(amount = amount, payee = it, modifier = PayeePadding) }
    if (state.showsProofPicker) OptionalProof(state = state, actions = actions, use = ProofPickerUse.Step, door = door)
}

/** Si la persona eligió «Pagaré al motorizado al llegar», y cómo cambiarlo. */
internal class DoorChoice(
    val chosen: Boolean,
    val choose: (Boolean) -> Unit,
)

/** Lo que dice la tarjeta cuando no manda transferir: el título, qué hacer y el enlace de ayuda. */
internal data class TransferHold(
    @param:StringRes val title: Int,
    @param:StringRes val body: Int,
    @param:StringRes val help: Int,
)

/**
 * Una sola indicación por caso ([PrepayUiState.holdsTransfer], o la oferta retirada con [PrepayUiState.doubtOutlivesOffer]). A
 * quien ya eligió su captura y no la puede enviar no se le dice que le pague al motorizado: quizá ya transfirió. Si eligió
 * [atDoor], ya dijo que no.
 */
internal fun transferHold(
    state: PrepayUiState,
    atDoor: Boolean,
): TransferHold {
    val details = (state.info as? PrepayInfoState.Ready)?.details
    val onlyAtDoor = details == null || (details.optional && !details.canUpload)
    val maybePaid = state.tried || (state.photo != null && !atDoor)
    val paidHelp = R.string.prepay_expired_paid_help
    return when {
        details?.outOfTries == true -> {
            TransferHold(R.string.prepay_refused_title, R.string.prepay_pay_at_door_only, paidHelp)
        }

        onlyAtDoor && maybePaid -> {
            TransferHold(R.string.prepay_not_sent_title, R.string.prepay_uncertain_help, R.string.prepay_help)
        }

        onlyAtDoor -> {
            TransferHold(R.string.prepay_unknown_title, R.string.prepay_pay_at_door_only, paidHelp)
        }

        else -> {
            TransferHold(R.string.prepay_unknown_title, R.string.prepay_no_account, paidHelp)
        }
    }
}

/**
 * La tarjeta sin a quién pagar ni cuánto transferir. Sigue preguntando y enseña cómo pagar cuando el servidor lo mande.
 * Quien ya transfirió sube su captura, si el servidor la admite, o escribe.
 */
@Composable
internal fun TransferHeld(
    state: PrepayUiState,
    hold: TransferHold,
    actions: PrepayActions,
    door: DoorChoice,
) {
    HoldNotice(title = hold.title, body = hold.body)
    val details = (state.info as? PrepayInfoState.Ready)?.details ?: return
    if (details.lastTry) LastTryNotice()
    if (!state.showsProofPicker) return
    if (details.optional) {
        OptionalProof(state = state, actions = actions, use = ProofPickerUse.AlreadyPaid, door = door)
    } else {
        ProofPicker(state = state, actions = actions, use = ProofPickerUse.AlreadyPaid)
    }
}

/** La captura opcional, o «Pagaré al motorizado al llegar», que la esconde hasta que se deshace. */
@Composable
private fun OptionalProof(
    state: PrepayUiState,
    actions: PrepayActions,
    use: ProofPickerUse,
    door: DoorChoice,
) {
    if (door.chosen) {
        Text(text = stringResource(R.string.prepay_pay_at_door_chosen), style = MaterialTheme.typography.bodyMedium)
        TindivoTextButton(text = stringResource(R.string.prepay_upload), onClick = { door.choose(false) }, flush = true)
    } else {
        ProofPicker(state = state, actions = actions, use = use)
        TindivoTextButton(
            text = stringResource(R.string.prepay_pay_at_door),
            onClick = { door.choose(true) },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}
