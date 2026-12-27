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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.tindivo.core.designsystem.TindivoPrimaryButton
import com.tindivo.core.designsystem.TindivoTextButton
import com.tindivo.customer.R
import com.tindivo.customer.ui.NumberedStep

/** Elegir la captura con el selector de fotos del sistema (sin permisos), verla, cambiarla y enviarla. */
@Composable
internal fun ProofPicker(
    state: PrepayUiState,
    actions: PrepayActions,
    use: ProofPickerUse = ProofPickerUse.Step,
) {
    val picker =
        rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
            actions.onPhotoPicked(uri?.toString())
        }
    val pick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
    val photo = state.photo
    val failure = (state.send as? SendState.Failed)?.problem
    val problem = failure?.takeUnless { use.alreadySays(it) }
    PickerFrame(use = use) {
        if (photo == null) {
            TindivoPrimaryButton(text = stringResource(R.string.prepay_upload), onClick = pick)
            Text(
                text = stringResource(R.string.prepay_upload_hint),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else if (use == ProofPickerUse.Retry) {
            SmallProof(photo = photo, problem = problem, onChange = pick)
        } else {
            // «Cambiar» es una salida, no la acción: texto bajo la imagen, sin competir con «Enviar comprobante».
            ProofPreview(photo = photo, modifier = Modifier.fillMaxWidth().heightIn(max = 240.dp))
            TindivoTextButton(text = stringResource(R.string.prepay_change), onClick = pick)
        }
        // Reintentar la misma foto: el aviso ya se leyó encima del botón, así que va debajo y «Reintentar» queda a la vista.
        val resending = use == ProofPickerUse.Retry && failure != null
        if (!resending) ProofNotice()
        if (problem != null && use != ProofPickerUse.Retry) SendFailure(problem = problem)
        if (problem?.needsAnotherPhoto == true) {
            TindivoPrimaryButton(text = stringResource(R.string.prepay_pick_other), onClick = pick)
        } else {
            // Sin foto «Enviar» se ve apagado y dice por qué (CA-PAY-P4).
            TindivoPrimaryButton(
                text = stringResource(sendLabel(use, failure)),
                onClick = actions.send,
                enabled = state.canSend,
            )
        }
        if (resending) ProofNotice()
        if (photo == null) {
            Text(
                text = stringResource(R.string.prepay_send_needs_photo),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** Quién verá la captura (CUS-PAY-015): encima de «Enviar comprobante» (CA-PAY-P8). */
@Composable
private fun ProofNotice() {
    Text(
        text = stringResource(R.string.prepay_proof_notice),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

/** La foto que no llegó, pequeña, con el motivo y «Cambiar» al lado. */
@Composable
private fun SmallProof(
    photo: String,
    problem: SendProblem?,
    onChange: () -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        ProofPreview(photo = photo, modifier = Modifier.size(72.dp))
        Column {
            if (problem != null) SendFailure(problem = problem)
            TindivoTextButton(text = stringResource(R.string.prepay_change), onClick = onChange)
        }
    }
}

/** La captura va en camino: solo eso, que no salga (el envío se cortaría) y la foto, sin nada que tocar. */
@Composable
internal fun SendingProof(photo: String?) {
    Column(
        verticalArrangement = Arrangement.spacedBy(4.dp),
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 3.dp)
            PrepayHeading(stringResource(R.string.prepay_sending))
        }
        Text(text = stringResource(R.string.prepay_sending_stay), style = MaterialTheme.typography.bodyLarge)
    }
    if (photo != null) ProofPreview(photo = photo, modifier = Modifier.fillMaxWidth().heightIn(max = 240.dp))
}

@Composable
private fun ProofPreview(
    photo: String,
    modifier: Modifier,
) {
    AsyncImage(
        model = photo,
        contentDescription = stringResource(R.string.prepay_preview_description),
        contentScale = ContentScale.Fit,
        modifier = modifier.clip(RoundedCornerShape(12.dp)),
    )
}

/**
 * El título del aviso ya dice este fallo. Con la captura incierta, además, «No pudimos enviarlo» afirmaría lo que no se sabe.
 */
private fun ProofPickerUse.alreadySays(problem: SendProblem): Boolean =
    when (this) {
        ProofPickerUse.Resend -> problem == SendProblem.Offline || problem == SendProblem.Generic
        ProofPickerUse.Retry -> problem == SendProblem.Generic
        ProofPickerUse.Step, ProofPickerUse.AlreadyPaid -> false
    }

/** Un solo botón principal: tras un fallo que se arregla insistiendo, ese mismo dice «Reintentar». */
@StringRes
private fun sendLabel(
    use: ProofPickerUse,
    problem: SendProblem?,
): Int =
    when {
        use == ProofPickerUse.Resend && (problem == null || use.alreadySays(problem)) -> R.string.prepay_send_again
        problem != null && problem !is SendProblem.Rejected -> R.string.prepay_retry
        use == ProofPickerUse.Resend -> R.string.prepay_send_again
        else -> R.string.prepay_send
    }

/** Mandar la misma foto volvería a fallar. */
private val SendProblem.needsAnotherPhoto: Boolean
    get() = this == SendProblem.Unreadable || this == SendProblem.TooLarge || this == SendProblem.HeicUnsupported

/** El paso 3 de los pasos para pagar, o el bloque suelto con su propio título. */
@Composable
private fun PickerFrame(
    use: ProofPickerUse,
    content: @Composable () -> Unit,
) {
    when (use) {
        ProofPickerUse.Step -> {
            NumberedStep(number = 3) {
                Text(text = stringResource(R.string.prepay_step_upload), style = MaterialTheme.typography.titleMedium)
                content()
            }
        }

        ProofPickerUse.AlreadyPaid -> {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(text = stringResource(R.string.prepay_already_paid), style = MaterialTheme.typography.titleMedium)
                content()
            }
        }

        ProofPickerUse.Resend, ProofPickerUse.Retry -> {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
        }
    }
}

/** Por qué no se envió, cerca del botón que lo arregla. */
@Composable
private fun SendFailure(problem: SendProblem) {
    val message =
        when (problem) {
            SendProblem.Offline -> stringResource(R.string.prepay_error_offline)
            SendProblem.Unreadable -> stringResource(R.string.prepay_error_unreadable)
            SendProblem.TooLarge -> stringResource(R.string.prepay_error_too_large)
            SendProblem.HeicUnsupported -> stringResource(R.string.prepay_error_heic)
            is SendProblem.Rejected -> problem.detail ?: stringResource(R.string.prepay_error_generic)
            SendProblem.NotSaved -> stringResource(R.string.prepay_error_not_saved)
            SendProblem.Generic -> stringResource(R.string.prepay_error_generic)
        }
    Text(
        text = message,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive },
    )
}
