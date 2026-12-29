package com.tindivo.customer.feature.checkout

import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.SegmentOption
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoField
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoRow
import com.tindivo.core.designsystem.TindivoRowAction
import com.tindivo.core.designsystem.TindivoRowDivider
import com.tindivo.core.designsystem.TindivoRowSupport
import com.tindivo.core.designsystem.TindivoRowTitle
import com.tindivo.core.designsystem.TindivoSectionTitle
import com.tindivo.core.designsystem.TindivoSegments
import com.tindivo.core.designsystem.TindivoSoftButton
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.customer.R
import com.tindivo.customer.ui.fields.formatPePhone
import com.tindivo.customer.ui.fields.normalizePePhoneInput

/** «Entrega»: delivery o recojo, la dirección (o el punto de recojo), el contacto y la nota para el motorizado. */
internal fun LazyListScope.deliverySection(
    state: CheckoutUiState,
    form: CheckoutFormActions,
    openSheet: (CheckoutSheet) -> Unit,
) {
    item(key = DELIVERY_ITEM_KEY) {
        Column(verticalArrangement = Arrangement.spacedBy(TindivoSpacing.item)) {
            TindivoSectionTitle(stringResource(R.string.checkout_delivery_title))
            if (state.acceptsPickup && state.acceptsDelivery) MethodSwitch(state, form)
            // Dirección, contacto y nota en una sola tarjeta, separadas por una línea.
            TindivoCard(modifier = Modifier.fillMaxWidth()) {
                if (state.isPickup) PickupPoint(state) else AddressBlock(state, openSheet)
                TindivoRowDivider()
                ContactBlock(state, openSheet)
                if (!state.isPickup) {
                    TindivoRowDivider()
                    DriverNote(state, form)
                }
            }
        }
    }
}

/** Delivery o recojo: un selector de dos segmentos. Para TalkBack son botones de radio de un mismo grupo. */
@Composable
private fun MethodSwitch(
    state: CheckoutUiState,
    form: CheckoutFormActions,
) {
    TindivoSegments(
        options =
            listOf(
                SegmentOption(stringResource(R.string.checkout_method_delivery), TindivoIcons.LocalShipping),
                SegmentOption(stringResource(R.string.checkout_method_pickup), TindivoIcons.Storefront),
            ),
        selected = if (state.isPickup) 1 else 0,
        onSelect = { form.onSetMethod(if (it == 1) DeliveryChoice.Pickup else DeliveryChoice.Delivery) },
    )
}

@Composable
private fun PickupPoint(state: CheckoutUiState) {
    TindivoRow(icon = TindivoIcons.Storefront) {
        TindivoRowTitle(state.businessName)
        // Solo lo que la carta trae: sin dirección o sin horario no se inventa nada.
        TindivoRowSupport(state.businessAddress ?: stringResource(R.string.checkout_pickup_at))
        state.closesAt?.let { TindivoRowSupport(stringResource(R.string.checkout_pickup_closes, it)) }
    }
}

@Composable
private fun AddressBlock(
    state: CheckoutUiState,
    openSheet: (CheckoutSheet) -> Unit,
) {
    val selected = state.selectedAddress
    if (selected == null) {
        TindivoRow(icon = TindivoIcons.Place, onClick = { openSheet(CheckoutSheet.AddAddress) }) {
            TindivoRowTitle(stringResource(R.string.checkout_address_title))
            TindivoRowSupport(stringResource(R.string.checkout_address_add_hint))
            TindivoRowAction(stringResource(R.string.checkout_address_add))
        }
        return
    }
    // Con una sola dirección también: desde la lista se agrega otra sin salir del checkout.
    TindivoRow(
        icon = TindivoIcons.Place,
        action = stringResource(R.string.checkout_address_change),
        onClick = { openSheet(CheckoutSheet.ChooseAddress) },
    ) {
        // La calle arriba y, debajo, cómo la llama la persona y la referencia: una idea por línea.
        TindivoRowTitle(selected.line ?: selected.label)
        val name = selected.label.takeIf { selected.line != null }
        val reference = selected.reference.takeIf { it.isNotBlank() }
        val support =
            if (name != null && reference != null) {
                stringResource(R.string.checkout_address_line_label, name, reference)
            } else {
                name ?: reference
            }
        support?.let { TindivoRowSupport(it) }
    }
    AddressWarnings(selected, onFix = { openSheet(CheckoutSheet.EditAddress(selected.id)) })
}

/** Lo que le falta a la dirección elegida, debajo de su fila y alineado con el texto (no con el icono). */
@Composable
private fun AddressWarnings(
    address: AddressUi,
    onFix: () -> Unit,
) {
    val noStreet = stringResource(R.string.checkout_address_no_street)
    val noReference = stringResource(R.string.checkout_address_no_reference)
    val noLocation = stringResource(R.string.checkout_address_no_location)
    val unconfirmed = stringResource(R.string.checkout_address_unconfirmed)
    val warnings =
        listOfNotNull(
            noStreet.takeIf { !address.lineOk },
            noReference.takeIf { !address.referenceOk },
            noLocation.takeIf { !address.hasLocation },
            unconfirmed.takeIf { address.hasLocation && !address.locationConfirmed },
        )
    if (warnings.isEmpty()) return
    Column(modifier = Modifier.padding(start = TEXT_INSET, end = TindivoSpacing.screen, bottom = TindivoSpacing.item)) {
        warnings.forEach { TindivoRowSupport(text = it, color = MaterialTheme.colorScheme.error) }
        if (!address.lineOk) TindivoRowSupport(stringResource(R.string.checkout_address_no_street_hint))
        TindivoSoftButton(text = stringResource(R.string.checkout_address_fix), onClick = onFix)
    }
}

@Composable
private fun ContactBlock(
    state: CheckoutUiState,
    openSheet: (CheckoutSheet) -> Unit,
) {
    val phone = state.phone
    // «Nombre · celular · Cambiar»: una fila que abre la hoja del nombre, igual que la dirección abre la suya.
    TindivoRow(
        icon = TindivoIcons.Person,
        action = stringResource(R.string.checkout_address_change),
        onClick = { openSheet(CheckoutSheet.EditName) },
    ) {
        TindivoRowTitle(state.name.ifBlank { stringResource(R.string.checkout_name_missing) })
        if (state.phoneVerified && phone != null) TindivoRowSupport(formatPePhone(normalizePePhoneInput(phone)))
    }
    if (!state.phoneVerified || phone == null) {
        TindivoRowDivider()
        TindivoRow(icon = TindivoIcons.Phone, onClick = { openSheet(CheckoutSheet.VerifyPhone) }) {
            TindivoRowTitle(stringResource(R.string.checkout_contact_title))
            TindivoRowSupport(
                text = stringResource(R.string.checkout_phone_missing),
                color = MaterialTheme.colorScheme.error,
            )
            TindivoRowAction(stringResource(R.string.checkout_phone_verify))
        }
    }
}

@Composable
private fun DriverNote(
    state: CheckoutUiState,
    form: CheckoutFormActions,
) {
    // La ayuda sale al escribir: vacía y sin foco, solo empujaba «¿Cómo pagas?» fuera de la vista.
    val interaction = remember { MutableInteractionSource() }
    val writing = interaction.collectIsFocusedAsState().value || state.note.isNotEmpty()
    val support: (@Composable () -> Unit)? =
        if (writing) ({ Text(stringResource(R.string.checkout_note_support)) }) else null
    TindivoField(
        value = state.note,
        onValueChange = form.onNote,
        label = stringResource(R.string.checkout_note_label),
        placeholder = stringResource(R.string.checkout_note_hint),
        supportingText = support,
        interactionSource = interaction,
        modifier = Modifier.padding(TindivoSpacing.screen),
    )
}

/** Donde empieza el texto de una fila con ícono: 16 de margen, 24 del ícono y 12 de separación. */
private val TEXT_INSET = 52.dp
