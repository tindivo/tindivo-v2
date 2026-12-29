package com.tindivo.customer.feature.cart

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.core.designsystem.NoticeTone
import com.tindivo.core.designsystem.SoftTone
import com.tindivo.core.designsystem.TindivoAmountButton
import com.tindivo.core.designsystem.TindivoAmountRow
import com.tindivo.core.designsystem.TindivoBottomBar
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoNotice
import com.tindivo.core.designsystem.TindivoPrimaryButton
import com.tindivo.core.designsystem.TindivoRowDivider
import com.tindivo.core.designsystem.TindivoRowSupport
import com.tindivo.core.designsystem.TindivoRowTitle
import com.tindivo.core.designsystem.TindivoSoftButton
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.core.designsystem.TindivoTextButton
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.core.designsystem.TindivoTopBar
import com.tindivo.customer.R
import com.tindivo.customer.feature.catalog.business.DishPhoto
import com.tindivo.customer.support.UNAVAILABLE_AMOUNT
import com.tindivo.customer.ui.closedUntilText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Une el ViewModel con la pantalla. [onAddMore] vuelve a la carta del negocio de la bolsa. */
@Composable
fun CartDestination(
    onBack: () -> Unit,
    onAddMore: (businessId: String) -> Unit,
    onSeeBusinesses: () -> Unit,
    onCheckout: () -> Unit,
    viewModel: CartViewModel = hiltViewModel(),
) {
    val state = viewModel.state.collectAsStateWithLifecycle().value
    LifecycleResumeEffect(viewModel) {
        viewModel.onShown()
        onPauseOrDispose {}
    }
    CartScreen(
        state = state,
        actions =
            CartActions(
                onBack = onBack,
                onAddMore = onAddMore,
                onSeeBusinesses = onSeeBusinesses,
                onCheckout = onCheckout,
                onChangeQuantity = viewModel::changeQuantity,
                onRemove = viewModel::remove,
                onClear = viewModel::clear,
                onRetry = viewModel::retry,
            ),
    )
}

class CartActions(
    val onBack: () -> Unit,
    val onAddMore: (String) -> Unit,
    val onSeeBusinesses: () -> Unit,
    val onChangeQuantity: (bag: BagRef, signature: String, delta: Int) -> Unit,
    val onRemove: (bag: BagRef, signature: String) -> Unit,
    val onClear: (BagRef) -> Unit,
    val onCheckout: () -> Unit,
    /** «Reintentar» cuando la carta no respondió: vuelve a pedirla y la validación se repite. */
    val onRetry: () -> Unit = {},
)

/**
 * La bolsa: el negocio y cuántos productos en la cabecera, los platos en una tarjeta que acaba en «Agregar más», el
 * subtotal en la suya, «Vaciar» al final y, fijo abajo, «Continuar» con el subtotal.
 */
@Composable
fun CartScreen(
    state: CartUiState,
    actions: CartActions,
) {
    // «Vaciar» vale para la bolsa que se veía al tocarlo (su huella): si cambia, o entra otra cuenta, la pregunta se va.
    val bag = (state as? CartUiState.Filled)?.bag
    var confirmingClear by rememberSaveable(bag?.viewer) { mutableStateOf<String?>(null) }
    LaunchedEffect(bag) { if (confirmingClear != bag?.fingerprint) confirmingClear = null }
    val issueSpot = rememberIssueSpot()
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            TindivoTopBar(
                title = stringResource(R.string.cart_title),
                subtitle = (state as? CartUiState.Filled)?.barSubtitle(),
                backLabel = stringResource(R.string.business_back),
                onBack = actions.onBack,
                scrolled = issueSpot.list.canScrollBackward,
            )
        },
        bottomBar = {
            if (state is CartUiState.Filled) {
                ContinueBar(state = state, actions = actions, onGoToIssue = { issueSpot.goTo(state.lines) })
            }
        },
    ) { innerPadding ->
        Column(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
            when (state) {
                CartUiState.Loading -> {
                    Unit
                }

                CartUiState.Empty -> {
                    EmptyBag(onSeeBusinesses = actions.onSeeBusinesses)
                }

                is CartUiState.Filled -> {
                    FilledBag(
                        state = state,
                        actions = actions,
                        issueSpot = issueSpot,
                        onClear = { confirmingClear = state.bag.fingerprint },
                    )
                }
            }
        }
    }
    if (bag != null && confirmingClear == bag.fingerprint) {
        ClearDialog(
            onCancel = { confirmingClear = null },
            onConfirm = {
                confirmingClear = null
                actions.onClear(bag)
            },
        )
    }
}

/** «La Florencia · 3 productos»: de quién es la bolsa y cuánto lleva. */
@Composable
private fun CartUiState.Filled.barSubtitle(): String {
    val units = lines.sumOf { it.quantity }
    return stringResource(
        R.string.cart_bar_summary,
        businessName,
        pluralStringResource(R.plurals.cart_units, units, units),
    )
}

/**
 * A dónde lleva el botón cuando hay platos que no se pueden pedir: el primero marcado. Baja (o sube) hasta él, lo resalta
 * para que el toque se note aunque ya estuviera a la vista, y le pasa el foco para TalkBack.
 */
private class IssueSpot(
    val list: LazyListState,
    private val scope: CoroutineScope,
) {
    val view = BringIntoViewRequester()
    val focus = FocusRequester()
    var highlighted by mutableStateOf<String?>(null)
        private set

    fun goTo(lines: List<CartLineUi>) {
        val first = lines.firstIssue() ?: return
        highlighted = first.signature
        scope.launch {
            // La tarjeta de los platos puede haber salido de la lista (bolsa larga, al final): entonces no hay a qué bajar.
            if (list.layoutInfo.visibleItemsInfo.none { it.index == LINES_ITEM }) list.animateScrollToItem(LINES_ITEM)
            view.bringIntoView()
            runCatching { focus.requestFocus() }
        }
    }
}

@Composable
private fun rememberIssueSpot(): IssueSpot {
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    return remember(list, scope) { IssueSpot(list, scope) }
}

private fun List<CartLineUi>.firstIssue(): CartLineUi? = firstOrNull { it.issue != null }

/** Los platos son el primer ítem de la lista de [FilledBag]. */
private const val LINES_ITEM = 0

/** El texto del botón según el estado: lo que dice cuando no avanza (CUS-CRT-009). */
@Composable
private fun CartUiState.Filled.buttonLabel(): String =
    when (gate) {
        ContinueGate.Validating -> {
            stringResource(R.string.cart_continue_loading)
        }

        ContinueGate.Retry -> {
            stringResource(R.string.cart_continue_retry)
        }

        ContinueGate.Closed -> {
            stringResource(R.string.cart_see_other_businesses)
        }

        ContinueGate.CatalogOnly -> {
            stringResource(R.string.cart_continue_catalog_only)
        }

        // «Quita lo agotado» solo si eso basta; un precio que cambió o un plato retirado no están agotados.
        ContinueGate.InvalidLines, ContinueGate.UnreadableAmount -> {
            stringResource(if (onlySoldOut) R.string.cart_continue_remove_sold_out else R.string.cart_continue_review)
        }

        ContinueGate.Ready -> {
            stringResource(R.string.cart_continue)
        }
    }

/** Lo que hace el botón, o `null` si no hay nada que hacer aún (cargando) o desde aquí (pedidos por WhatsApp). */
private fun buttonAction(
    gate: ContinueGate,
    actions: CartActions,
    onGoToIssue: () -> Unit,
): (() -> Unit)? =
    when (gate) {
        ContinueGate.Ready -> actions.onCheckout
        ContinueGate.Retry -> actions.onRetry
        ContinueGate.InvalidLines, ContinueGate.UnreadableAmount -> onGoToIssue
        ContinueGate.Closed -> actions.onSeeBusinesses
        ContinueGate.Validating, ContinueGate.CatalogOnly -> null
    }

/**
 * La barra de abajo: con el negocio cerrado, cuándo abre y que la bolsa se queda; y el botón, que siempre dice qué hacer
 * ([buttonLabel], [buttonAction]).
 */
@Composable
private fun ContinueBar(
    state: CartUiState.Filled,
    actions: CartActions,
    onGoToIssue: () -> Unit,
) {
    TindivoBottomBar {
        if (state.gate == ContinueGate.Closed) ClosedNotice(state.closed)
        ContinueButton(
            label = state.buttonLabel(),
            subtotal = state.subtotal,
            gate = state.gate,
            onClick = buttonAction(state.gate, actions, onGoToIssue),
        )
    }
}

/** «Cerrado · abre hoy a las 19:00. Tu bolsa se queda guardada.»: la misma hora y el mismo texto que la carta. */
@Composable
private fun ClosedNotice(closed: BagClosed?) {
    val pill = closedUntilText(closed?.opensAt, closed?.daysAhead ?: 0, closed?.opensDay)
    TindivoNotice(text = stringResource(R.string.cart_closed_saved, pill))
}

/**
 * «Continuar» y el subtotal. El importe solo sale cuando se puede continuar; con un importe roto dice «—», nunca un
 * total parcial.
 */
@Composable
private fun ContinueButton(
    label: String,
    subtotal: String,
    gate: ContinueGate,
    onClick: (() -> Unit)?,
) {
    val showsTotal = gate == ContinueGate.Ready || gate == ContinueGate.UnreadableAmount
    val unavailable = stringResource(R.string.cart_price_unavailable_a11y)
    val spoken = if (subtotal == UNAVAILABLE_AMOUNT) unavailable else subtotal
    TindivoAmountButton(
        text = label,
        amount = subtotal.takeIf { showsTotal },
        description = if (showsTotal) "$label, $spoken" else label,
        onClick = onClick ?: {},
        enabled = onClick != null,
    )
}

@Composable
private fun EmptyBag(onSeeBusinesses: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(TindivoSpacing.screen),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.screen, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            modifier = Modifier.size(96.dp).background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = TindivoIcons.ShoppingBag,
                contentDescription = null,
                tint = TindivoColors.brandText,
                modifier = Modifier.size(44.dp),
            )
        }
        Text(text = stringResource(R.string.cart_empty), style = MaterialTheme.typography.titleLarge)
        TindivoPrimaryButton(text = stringResource(R.string.cart_see_businesses), onClick = onSeeBusinesses)
    }
}

@Composable
private fun FilledBag(
    state: CartUiState.Filled,
    actions: CartActions,
    issueSpot: IssueSpot,
    onClear: () -> Unit,
) {
    val firstIssue = state.lines.firstIssue()?.signature
    LazyColumn(
        state = issueSpot.list,
        modifier = Modifier.fillMaxSize(),
        contentPadding =
            PaddingValues(
                start = TindivoSpacing.screen,
                end = TindivoSpacing.screen,
                top = TindivoSpacing.tight,
                bottom = TindivoSpacing.section,
            ),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.screen),
    ) {
        item {
            TindivoCard(modifier = Modifier.fillMaxWidth()) {
                // Una sola tarjeta, como el tablero; `key` da a cada plato su identidad (la de `items(key = …)`), así
                // que quitar uno no le pasa su estado al siguiente.
                state.lines.forEachIndexed { index, line ->
                    key(line.signature) {
                        if (index > 0) {
                            TindivoRowDivider()
                        }
                        CartLineRow(
                            line = line,
                            bag = state.bag,
                            actions = actions,
                            highlighted = line.issue != null && line.signature == issueSpot.highlighted,
                            modifier =
                                if (line.signature == firstIssue) {
                                    Modifier
                                        .bringIntoViewRequester(issueSpot.view)
                                        .focusRequester(issueSpot.focus)
                                        .focusable()
                                } else {
                                    Modifier
                                },
                        )
                    }
                }
                TindivoRowDivider()
                AddMoreRow(businessName = state.businessName, onClick = { actions.onAddMore(state.businessId) })
            }
        }
        bagNotice(state.gate)?.let { notice ->
            // Se anuncia al aparecer y otra vez si el reintento vuelve a fallar (el aviso se recompone).
            item { TindivoNotice(text = stringResource(notice), tone = NoticeTone.Danger) }
        }
        item { TotalsCard(subtotal = state.subtotal) }
        // Destructivo y poco frecuente: al final, sobre rojo sutil, y con confirmación antes de vaciar.
        item {
            Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                TindivoSoftButton(
                    text = stringResource(R.string.cart_clear),
                    onClick = onClear,
                    tone = SoftTone.Danger,
                    icon = TindivoIcons.Delete,
                )
            }
        }
    }
}

@Composable
private fun CartLineRow(
    line: CartLineUi,
    bag: BagRef,
    actions: CartActions,
    highlighted: Boolean,
    modifier: Modifier = Modifier,
) {
    val background =
        if (highlighted) MaterialTheme.colorScheme.error.copy(alpha = HIGHLIGHT_ALPHA) else Color.Transparent
    Row(
        modifier = modifier.fillMaxWidth().background(background).padding(TindivoSpacing.screen),
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.screen),
    ) {
        // La foto que se guardó al agregar el plato; sin ella (o mientras carga) va el isotipo sobre crema.
        DishPhoto(
            imageUrl = line.imageUrl,
            shape = RoundedCornerShape(14.dp),
            markWidth = 36.dp,
            modifier = Modifier.size(64.dp),
        )
        Column(modifier = Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item)) {
                TindivoRowTitle(text = line.name, modifier = Modifier.weight(1f))
                AmountText(text = line.total)
            }
            // El rojo hondo: el de error no llega a 4,5:1 sobre la fila resaltada.
            line.issue?.let {
                TindivoRowSupport(stringResource(it.textRes()), color = MaterialTheme.colorScheme.onErrorContainer)
            }
            line.options.forEach { TindivoRowSupport(stringResource(R.string.cart_option, it.group, it.option)) }
            line.note?.let { TindivoRowSupport(stringResource(R.string.cart_line_note, it)) }
            QuantityControls(
                line = line,
                bag = bag,
                actions = actions,
                modifier = Modifier.padding(top = TindivoSpacing.tight),
            )
        }
    }
}

/** El plato al que llevó el botón: un fondo rojo muy suave, para que su aviso se siga leyendo. */
private const val HIGHLIGHT_ALPHA = 0.08f

@Composable
private fun QuantityControls(
    line: CartLineUi,
    bag: BagRef,
    actions: CartActions,
    modifier: Modifier = Modifier,
) {
    Row(modifier = modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(
            modifier =
                Modifier.height(TindivoSpacing.touchTarget).softCapsule(MaterialTheme.colorScheme.surfaceVariant),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (line.minusRemoves) {
                // Con una sola unidad el «−» es un tacho: quita el plato, y por eso «Quitar» ya no hace falta.
                StepIcon(
                    icon = TindivoIcons.Delete,
                    description = stringResource(R.string.cart_line_remove, line.name),
                    tint = MaterialTheme.colorScheme.error,
                    onClick = { actions.onRemove(bag, line.signature) },
                )
            } else {
                StepIcon(
                    icon = TindivoIcons.Remove,
                    description = stringResource(R.string.cart_line_less, line.name),
                    onClick = { actions.onChangeQuantity(bag, line.signature, -1) },
                )
            }
            Text(text = line.quantity.toString(), style = MaterialTheme.typography.titleMedium)
            StepIcon(
                icon = TindivoIcons.Add,
                description = stringResource(R.string.cart_line_more, line.name),
                enabled = line.canIncrease,
                onClick = { actions.onChangeQuantity(bag, line.signature, 1) },
            )
        }
        Spacer(modifier = Modifier.weight(1f))
        if (!line.minusRemoves) {
            TextButton(
                onClick = { actions.onRemove(bag, line.signature) },
                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant),
                contentPadding = PaddingValues(start = TindivoSpacing.section),
                modifier = Modifier.heightIn(min = TindivoSpacing.touchTarget),
            ) {
                Text(text = stringResource(R.string.cart_remove), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
private fun StepIcon(
    icon: ImageVector,
    description: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    tint: Color = LocalContentColor.current,
) {
    IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.size(TindivoSpacing.touchTarget)) {
        // Al tope, el «+» se apaga con su propio color; el tinte fijo es solo el del tacho.
        val color = if (enabled) tint else LocalContentColor.current
        Icon(icon, contentDescription = description, tint = color, modifier = Modifier.size(20.dp))
    }
}

/** El relleno del selector mide 40 dp a la vista; los botones de dentro siguen midiendo 48. */
private fun Modifier.softCapsule(color: Color): Modifier =
    drawBehind {
        val inset = 4.dp.toPx()
        val height = size.height - inset * 2
        drawRoundRect(
            color = color,
            topLeft = Offset(0f, inset),
            size = Size(size.width, height),
            cornerRadius = CornerRadius(height / 2),
        )
    }

/** «Agregar más de …»: la última fila de la tarjeta de los platos, sin contorno. */
@Composable
private fun AddMoreRow(
    businessName: String,
    onClick: () -> Unit,
) {
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .clickable(role = Role.Button, onClick = onClick)
                .heightIn(min = TindivoSpacing.primaryButtonHeight)
                .padding(horizontal = TindivoSpacing.screen, vertical = TindivoSpacing.item),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
    ) {
        Icon(
            TindivoIcons.Add,
            contentDescription = null,
            tint = TindivoColors.brandText,
            modifier = Modifier.size(20.dp),
        )
        Text(
            text = stringResource(R.string.cart_add_more_from, businessName),
            style = MaterialTheme.typography.labelLarge,
            color = TindivoColors.brandText,
            modifier = Modifier.weight(1f),
        )
    }
}

/** El aviso de la bolsa cuando no se puede continuar por culpa de la carta, o `null` si no hay. */
private fun bagNotice(gate: ContinueGate): Int? =
    when (gate) {
        ContinueGate.Retry -> R.string.cart_notice_menu_unavailable
        ContinueGate.UnreadableAmount -> R.string.cart_notice_amount_unavailable
        else -> null
    }

private fun LineIssue.textRes(): Int =
    when (this) {
        LineIssue.Removed -> R.string.cart_issue_removed
        LineIssue.PriceUnavailable -> R.string.cart_issue_price_unavailable
        LineIssue.SoldOut -> R.string.cart_issue_sold_out
        LineIssue.OutOfWindow -> R.string.cart_issue_out_of_window
        LineIssue.PriceChanged -> R.string.cart_issue_price_changed
        LineIssue.OptionRemoved -> R.string.cart_issue_option_removed
    }

/** La raya de «no se puede mostrar» se lee «Precio no disponible». */
@Composable
private fun Modifier.spokenAmount(amount: String): Modifier {
    val unavailable = stringResource(R.string.cart_price_unavailable_a11y)
    return semantics { if (amount == UNAVAILABLE_AMOUNT) contentDescription = unavailable }
}

@Composable
private fun AmountText(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyLarge,
        maxLines = 1,
        softWrap = false,
        modifier = Modifier.spokenAmount(text),
    )
}

@Composable
private fun TotalsCard(subtotal: String) {
    TindivoCard(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(TindivoSpacing.screen),
            verticalArrangement = Arrangement.spacedBy(TindivoSpacing.hairline),
        ) {
            TindivoAmountRow(
                label = stringResource(R.string.cart_subtotal),
                amount = subtotal,
                total = true,
                amountModifier = Modifier.spokenAmount(subtotal),
            )
            TindivoRowSupport(stringResource(R.string.cart_shipping_note))
        }
    }
}

@Composable
private fun ClearDialog(
    onCancel: () -> Unit,
    onConfirm: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onCancel,
        title = { Text(stringResource(R.string.cart_clear_title)) },
        dismissButton = { TindivoTextButton(text = stringResource(R.string.cart_clear_cancel), onClick = onCancel) },
        confirmButton = {
            TindivoTextButton(
                text = stringResource(R.string.cart_clear_confirm),
                onClick = onConfirm,
                destructive = true,
            )
        },
    )
}

@Preview(showBackground = true)
@Composable
private fun CartPreview() {
    val line =
        CartLineUi(
            signature = "a",
            name = "Pollo a la brasa",
            options = listOf(CartOptionUi("Tamaño", "1/4")),
            note = "sin ají",
            quantity = 2,
            total = "S/ 25.00",
            canIncrease = true,
            imageUrl = null,
        )
    TindivoTheme {
        CartScreen(
            state =
                CartUiState.Filled(
                    bag = BagRef(viewer = null, fingerprint = "a"),
                    businessId = "n",
                    businessName = "Pollería Don Lucho",
                    lines = listOf(line),
                    subtotal = "S/ 25.00",
                ),
            actions = CartActions({}, {}, {}, { _, _, _ -> }, { _, _ -> }, {}, {}),
        )
    }
}
