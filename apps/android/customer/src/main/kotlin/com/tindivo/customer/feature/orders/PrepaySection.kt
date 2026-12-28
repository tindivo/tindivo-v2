package com.tindivo.customer.feature.orders

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.tindivo.core.designsystem.TindivoPrimaryButton
import com.tindivo.core.designsystem.TindivoTextButton
import com.tindivo.customer.R
import com.tindivo.customer.ui.NumberedStep

/**
 * «Paga tu pedido»: cuánto y a quién pagar, el tiempo que queda y la subida de la captura. [amount] es el total del
 * pedido tal como lo mandó el servidor, ya con «S/»: la app no calcula ningún importe. [supportLink] es la ayuda de este
 * pedido por WhatsApp: con el plazo vencido, quien ya transfirió escribe por ahí. [optionalOrder]: el pedido no espera el pago
 * (captura opcional), así que si la oferta se retira ningún cambio de estado dirá en qué quedó.
 */
@Composable
internal fun PrepaySection(
    state: PrepayUiState,
    amount: String,
    actions: PrepayActions,
    supportLink: String?,
    onOpenLink: (String) -> Unit,
    optionalOrder: Boolean = false,
) {
    // Se decide aquí y no junto al selector para que no se olvide si la cuenta desaparece y vuelve.
    var atDoor by rememberSaveable { mutableStateOf(false) }
    val door = DoorChoice(chosen = atDoor, choose = { atDoor = it })
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            // Con la captura ya enviada no se vuelve a ordenar pagar, diga lo que diga `prepay-info` (que quizá ya no espera
            // el pago, justamente porque la recibió): solo que el negocio la está revisando.
            if (state.send is SendState.Sent && !state.isOptional) {
                PrepayHeading(stringResource(R.string.prepay_title_in_review))
                SentNotice()
                return@Column
            }
            // Mientras sube va todo bien: ni cómo pagar ni avisos, solo que sube. Vencido, lo dice su propio aviso.
            if (state.send is SendState.Sending && !state.expiredUnpaid) {
                SendingProof(photo = state.photo)
                return@Column
            }
            // Quizá la captura llegó: ni se manda pagar otra vez ni se dice que se acabó el tiempo (C1D-003).
            if (state.proofUncertain) {
                UncertainProof(state = state, actions = actions)
                SupportLink(link = supportLink, onOpenLink = onOpenLink, label = R.string.prepay_help)
                return@Column
            }
            // Vencido no se manda pagar ni se deja a la vista con qué: la transferencia se hace fuera de la app y nadie
            // la pararía. El detalle se vuelve a consultar solo y dirá en qué quedó el pedido (C1-007).
            if (state.expiredUnpaid) {
                ExpiredNotice(sending = state.send is SendState.Sending)
                SupportLink(link = supportLink, onOpenLink = onOpenLink, label = R.string.prepay_expired_paid_help)
                return@Column
            }
            // Con una que no llegó va primero su aviso: dice qué pasó y tampoco manda pagar.
            if (state.deadlineUnknown && !state.tried) {
                DeadlineUnknown(state = state, actions = actions)
                SupportLink(link = supportLink, onOpenLink = onOpenLink, label = R.string.prepay_help)
                return@Column
            }
            // Se quiso mandar una captura y no consta que llegara (C1D-003), o el celular perdió la constancia (C1D-005):
            // quizá ya transfirió, así que no se enseña a quién pagar.
            if (state.recordUnknown && state.info !is PrepayInfoState.NotAwaiting) {
                RecordUnknown(state = state, actions = actions)
                SupportLink(link = supportLink, onOpenLink = onOpenLink, label = R.string.prepay_help)
                return@Column
            }
            // La captura no llegó y ya no se puede subir otra: sin este aviso la tarjeta desaparecería sin decir nada.
            if (optionalOrder && state.doubtOutlivesOffer) {
                HoldNotice(title = R.string.prepay_not_sent_title, body = R.string.prepay_uncertain_help)
                SupportLink(link = supportLink, onOpenLink = onOpenLink, label = R.string.prepay_help)
                return@Column
            }
            // Quien se guardó el número de antes no debe transferir: quizá nadie podría confirmarlo (C1P-R1-001).
            if (state.holdsTransfer) {
                val hold = transferHold(state = state, atDoor = atDoor)
                TransferHeld(state = state, hold = hold, actions = actions, door = door)
                SupportLink(link = supportLink, onOpenLink = onOpenLink, label = hold.help)
                return@Column
            }
            // Si el servidor ya no espera el pago, «Paga tu pedido» contradiría el aviso: va solo el aviso.
            if (state.info !is PrepayInfoState.NotAwaiting) PrepayTitle(state)
            when (val info = state.info) {
                PrepayInfoState.Idle, PrepayInfoState.Loading -> {
                    OrdersLoading()
                }

                is PrepayInfoState.Failed -> {
                    Text(text = stringResource(R.string.prepay_info_error), style = MaterialTheme.typography.bodyLarge)
                    RetryInfoButton(actions = actions)
                }

                // El detalle se vuelve a consultar solo y dirá en qué quedó el pedido.
                PrepayInfoState.NotAwaiting -> {
                    Text(
                        text = stringResource(R.string.prepay_not_awaiting),
                        style = MaterialTheme.typography.bodyLarge,
                    )
                }

                is PrepayInfoState.Ready -> {
                    if (info.details.optional) {
                        OptionalContent(
                            state = state,
                            details = info.details,
                            amount = amount,
                            actions = actions,
                            door = door,
                        )
                    } else {
                        ReadyContent(state = state, details = info.details, amount = amount, actions = actions)
                    }
                }
            }
        }
    }
}

/** El detalle del pedido ya trae el pago confirmado: solo eso, sin nada con qué pagar (C1D-002). */
@Composable
internal fun PaidCard() {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            PrepayHeading(stringResource(R.string.prepay_title_verified))
            PaymentVerifiedNotice()
        }
    }
}

@Composable
internal fun PaymentVerifiedNotice() {
    Text(
        text = stringResource(R.string.prepay_verified),
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    )
}

@Composable
private fun ReadyContent(
    state: PrepayUiState,
    details: PrepayDetails,
    amount: String,
    actions: PrepayActions,
) {
    val business = details.businessName.ifBlank { stringResource(R.string.order_business_fallback) }
    Text(text = stringResource(R.string.prepay_confirmed, business), style = MaterialTheme.typography.bodyLarge)
    if (details.lastTry) LastTryNotice()
    // «Te quedan N min» va fija arriba de la pantalla (PrepayCountdownPill); si venció, o si no hay a quién pagar,
    // PrepaySection no llega aquí.
    details.payee?.let { PrepayPayeeCard(amount = amount, payee = it) }
    if (state.showsProofPicker) ProofPicker(state = state, actions = actions)
}

/**
 * El título: «Paga tu pedido», o, en el pago opcional, «Paga a <negocio>» con «Con Yape o Plin» debajo. Con el pago ya
 * confirmado por el negocio, o con la captura enviada y sin revisar, no se ordena pagar: «Pago confirmado» o «Captura
 * enviada», sin la línea de las billeteras. En el prepago normal, mientras cargan los datos sin que conste el plazo, o sin
 * leer si quedó una captura incierta, no hay título: «Paga tu pedido» ya sería una orden (C1D-001, C1D-003).
 */
@Composable
private fun PrepayTitle(state: PrepayUiState) {
    val details = (state.info as? PrepayInfoState.Ready)?.details?.takeIf { it.optional }
    when {
        details == null -> {
            if (state.hasTimeLeft && !state.recordPending) PrepayHeading(stringResource(R.string.prepay_title))
        }

        details.paymentConfirmed -> {
            PrepayHeading(stringResource(R.string.prepay_title_verified))
        }

        details.proofInReview || state.send is SendState.Sent -> {
            PrepayHeading(stringResource(R.string.prepay_title_in_review))
        }

        else -> {
            PayToTitle(details)
        }
    }
}

@Composable
internal fun PrepayHeading(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleLarge,
        fontWeight = FontWeight.Bold,
        modifier = Modifier.semantics { heading() },
    )
}

/** «Paga a <negocio>» con «Con Yape o Plin» debajo: el pago único que todavía se puede hacer desde aquí. */
@Composable
private fun PayToTitle(details: PrepayDetails) {
    val business = details.businessName.ifBlank { stringResource(R.string.order_business_fallback) }
    Column {
        PrepayHeading(stringResource(R.string.prepay_title_business, business))
        Text(
            text = stringResource(R.string.prepay_with_wallets),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** Ya se rechazó un comprobante y queda un solo intento. */
@Composable
internal fun LastTryNotice() {
    Text(
        text = stringResource(R.string.prepay_last_try),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.error,
    )
}

/**
 * La pastilla fija de arriba: «Te quedan N min», en rojo en el último tramo del plazo. Vive fuera del desplazamiento del
 * detalle (ver `OrderBody`) para que se vea con el comprobante a medio subir. Vencido no se pinta: sale su aviso.
 */
@Composable
internal fun PrepayCountdownPill(countdown: PrepayCountdown) {
    val remaining = countdown as? PrepayCountdown.Remaining ?: return
    val minutes = remaining.minutes.toInt()
    val scheme = MaterialTheme.colorScheme
    val urgent = remaining.urgent
    Surface(
        color = if (urgent) scheme.errorContainer else scheme.surfaceContainerHigh,
        contentColor = if (urgent) scheme.onErrorContainer else scheme.onSurface,
        shape = CircleShape,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    ) {
        Text(
            text = pluralStringResource(R.plurals.prepay_time_left, minutes, minutes),
            style = MaterialTheme.typography.titleSmall,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
    }
}

/** El plazo venció. Con [sending], la captura que ya iba en camino sigue subiendo y el servidor aún puede aceptarla. */
@Composable
private fun ExpiredNotice(sending: Boolean) {
    Column(modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
        Text(
            text = stringResource(R.string.prepay_expired_title),
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.semantics { heading() },
        )
        Text(text = stringResource(R.string.prepay_expired_body), style = MaterialTheme.typography.bodyMedium)
        if (sending) {
            Text(text = stringResource(R.string.prepay_sending), style = MaterialTheme.typography.bodyLarge)
            Text(text = stringResource(R.string.prepay_sending_stay), style = MaterialTheme.typography.bodyLarge)
        }
    }
}

/**
 * No se sabe cuánto queda para pagar: no se manda transferir ni se dice que venció. Quien ya transfirió puede subir su
 * captura (el servidor decide si la acepta).
 */
@Composable
private fun DeadlineUnknown(
    state: PrepayUiState,
    actions: PrepayActions,
) {
    HoldNotice(title = R.string.prepay_unknown_title, body = R.string.prepay_unknown_body)
    if ((state.info as? PrepayInfoState.Ready)?.details?.lastTry == true) LastTryNotice()
    if (state.showsProofPicker) ProofPicker(state = state, actions = actions, use = ProofPickerUse.AlreadyPaid)
}

/**
 * Se mandó una captura y no se sabe si llegó. Reenviar la misma no gasta otro intento ni la sube dos veces ([ProofSender]);
 * con el plazo vencido o los datos sin leer no se ofrece, y queda escribir. Si el servidor rechazó el reenvío, ya no se
 * dice que no se sabe: se relee el pedido y, si no se puede, queda reintentar esa lectura o escribir. Si al releer no consta
 * ninguna, sigue sin mandarse pagar y se puede enviar otra.
 */
@Composable
private fun UncertainProof(
    state: PrepayUiState,
    actions: PrepayActions,
) {
    val refused = state.resendRefused
    val checking = state.reconciling || state.info is PrepayInfoState.Loading
    val body =
        when {
            checking && refused -> R.string.prepay_refused_checking
            checking -> R.string.prepay_uncertain_checking
            state.showsProofPicker -> R.string.prepay_uncertain_resend
            else -> R.string.prepay_uncertain_help
        }
    HoldNotice(title = if (refused) R.string.prepay_refused_title else R.string.prepay_uncertain_title, body = body)
    if (state.info is PrepayInfoState.Failed) RetryInfoButton(actions = actions)
    if (state.showsProofPicker) ProofPicker(state = state, actions = actions, use = ProofPickerUse.Resend)
}

/**
 * Se quiso mandar una captura que no llegó, o no se sabe si ya se mandó una de este pedido. Quien ya transfirió puede subirla
 * (es la acción principal) o escribir; quien no, lo dice y ve cómo pagar: sin esa salida, un registro perdido se lo impediría
 * para siempre. Si eso no se pudo guardar se dice por qué: tampoco se podría mandar después la captura.
 */
@Composable
private fun RecordUnknown(
    state: PrepayUiState,
    actions: PrepayActions,
) {
    val title = if (state.tried) R.string.prepay_not_sent_title else R.string.prepay_unknown_title
    val use = if (state.tried) ProofPickerUse.Retry else ProofPickerUse.AlreadyPaid
    HoldNotice(title = title, body = R.string.prepay_record_unknown_body)
    if (state.recordBlocked) {
        Text(
            text = stringResource(R.string.prepay_not_paid_blocked),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
    if ((state.info as? PrepayInfoState.Ready)?.details?.lastTry == true) LastTryNotice()
    if (state.info is PrepayInfoState.Failed) RetryInfoButton(actions = actions)
    if (state.showsProofPicker) ProofPicker(state = state, actions = actions, use = use)
    if (state.canSayNotPaid) {
        TindivoTextButton(text = stringResource(R.string.prepay_not_paid_yet), onClick = actions.notPaidYet)
    }
}

/** Vuelve a leer `prepay-info`. */
@Composable
private fun RetryInfoButton(actions: PrepayActions) {
    OutlinedButton(onClick = actions.retryInfo, modifier = Modifier.heightIn(min = 48.dp)) {
        Text(text = stringResource(R.string.prepay_retry))
    }
}

/** Por qué ahora no se manda pagar: el título y qué hacer mientras tanto. Se anuncia solo. */
@Composable
internal fun HoldNotice(
    @StringRes title: Int,
    @StringRes body: Int,
) {
    Column(modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
        PrepayHeading(stringResource(title))
        Text(text = stringResource(body), style = MaterialTheme.typography.bodyLarge)
    }
}

@Composable
internal fun SentNotice() {
    Text(
        text = stringResource(R.string.prepay_sent),
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    )
}
