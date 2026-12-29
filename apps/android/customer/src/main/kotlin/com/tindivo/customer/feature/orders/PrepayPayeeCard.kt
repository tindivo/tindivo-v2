package com.tindivo.customer.feature.orders

import android.content.ClipData
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.tindivo.core.designsystem.TindivoRowSupport
import com.tindivo.core.designsystem.TindivoSoftButton
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.core.designsystem.TindivoTextButton
import com.tindivo.customer.R
import com.tindivo.customer.ui.NumberedStep
import kotlinx.coroutines.launch

/**
 * Cuánto se paga, en grande, y los pasos 1 y 2: «Copia el número» y «Paga S/ X en Yape». [amount] es el total del
 * servidor ya con «S/»; el monto también se copia, para no teclearlo. El QR queda plegado tras «Ver QR».
 */
@Composable
internal fun PrepayPayeeCard(
    amount: String,
    payee: PrepayPayee,
    modifier: Modifier = Modifier,
) {
    val walletName = stringResource(payee.wallet.nameRes())
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(TindivoSpacing.section)) {
        Column {
            TindivoRowSupport(stringResource(R.string.prepay_amount_label))
            Text(text = amount, style = MaterialTheme.typography.displaySmall)
        }
        NumberedStep(number = 1) {
            StepTitle(stringResource(R.string.prepay_step_copy))
            Account(payee = payee, walletName = walletName)
        }
        NumberedStep(number = 2) {
            StepTitle(stringResource(R.string.prepay_step_pay, amount, walletName))
            QrToggle(qr = payee.qrUrl, walletName = walletName) {
                CopyButton(
                    label = stringResource(R.string.prepay_copy_amount),
                    text = amountToCopy(amount),
                    description = stringResource(R.string.prepay_copy_amount_description, amount),
                )
            }
        }
    }
}

/** El título de un paso para pagar: 16/22. */
@Composable
internal fun StepTitle(text: String) {
    Text(text = text, style = MaterialTheme.typography.titleMedium)
}

/** El número, con de quién es debajo, y «Copiar» al lado; sin recuadro. */
@Composable
private fun Account(
    payee: PrepayPayee,
    walletName: String,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(text = payee.accountNumber, style = MaterialTheme.typography.titleLarge)
            TindivoRowSupport(stringResource(R.string.prepay_wallet_of_business, walletName))
            payee.accountName?.let { TindivoRowSupport(it) }
        }
        CopyButton(
            label = stringResource(R.string.prepay_copy),
            text = payee.accountNumber,
            description = stringResource(R.string.prepay_copy_description, payee.accountNumber),
        )
    }
}

/** Copia [text] al portapapeles y dice «Copiado»; [description] es lo que lee TalkBack antes de copiar. */
@Composable
private fun CopyButton(
    label: String,
    text: String,
    description: String,
) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember(text) { mutableStateOf(false) }
    val copiedText = stringResource(R.string.prepay_copied)
    TindivoSoftButton(
        text = if (copied) copiedText else label,
        onClick = {
            scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(text, text))) }
            copied = true
        },
        modifier =
            Modifier.semantics {
                contentDescription = if (copied) copiedText else description
                liveRegion = LiveRegionMode.Polite
            },
    )
}

/**
 * «Ver QR», junto a [copyAmount], despliega el código; plegado no ocupa media pantalla. Sin QR, dice desde dónde
 * transferir.
 */
@Composable
private fun QrToggle(
    qr: String?,
    walletName: String,
    copyAmount: @Composable () -> Unit,
) {
    if (qr == null) {
        TindivoRowSupport(stringResource(R.string.prepay_no_qr, walletName))
        copyAmount()
        return
    }
    var shown by rememberSaveable { mutableStateOf(false) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.tight)) {
        copyAmount()
        TindivoSoftButton(
            text = stringResource(if (shown) R.string.prepay_hide_qr else R.string.prepay_show_qr),
            onClick = { shown = !shown },
        )
    }
    if (shown) QrPreview(url = qr, walletName = walletName)
}

@Composable
private fun QrPreview(
    url: String,
    walletName: String,
) {
    var zoomed by rememberSaveable { mutableStateOf(false) }
    val description = stringResource(R.string.prepay_qr_description, walletName)
    Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        AsyncImage(
            model = url,
            contentDescription = description,
            contentScale = ContentScale.Fit,
            modifier =
                Modifier
                    .size(160.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(role = Role.Button) { zoomed = true },
        )
        Text(
            text = stringResource(R.string.prepay_qr_hint, walletName),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (zoomed) {
        AlertDialog(
            onDismissRequest = { zoomed = false },
            confirmButton = {
                TindivoTextButton(text = stringResource(R.string.prepay_close), onClick = { zoomed = false })
            },
            text = {
                AsyncImage(
                    model = url,
                    contentDescription = description,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxWidth().sizeIn(minHeight = 280.dp),
                )
            },
        )
    }
}

private fun PayWallet?.nameRes(): Int =
    when (this) {
        PayWallet.Yape -> R.string.prepay_wallet_yape
        PayWallet.Plin -> R.string.prepay_wallet_plin
        PayWallet.Other, null -> R.string.prepay_wallet_any
    }
