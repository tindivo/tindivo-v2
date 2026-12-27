package com.tindivo.customer.feature.cart

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tindivo.core.designsystem.TindivoBorder
import com.tindivo.core.designsystem.TindivoCard
import com.tindivo.core.designsystem.TindivoColors
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.core.designsystem.TindivoPrimaryButton
import com.tindivo.core.designsystem.TindivoSpacing
import com.tindivo.core.designsystem.TindivoTextButton
import com.tindivo.core.designsystem.TindivoTheme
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
 * La bolsa (tablero «Bolsa»): barra blanca con «Vaciar» en rojo, el negocio arriba, los platos en una tarjeta con
 * su miniatura, «Agregar más» como píldora, el subtotal en su tarjeta y, fija abajo, la píldora «Continuar» con el
 * subtotal. Las acciones son las mismas de siempre: aquí solo cambia cómo se ve.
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
            CartTopBar(
                units = (state as? CartUiState.Filled)?.lines?.sumOf { it.quantity },
                onBack = actions.onBack,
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

/** [units] es `null` con la bolsa vacía: entonces no hay contador. «Vaciar» no va aquí: está al final de la lista. */
@Composable
private fun CartTopBar(
    units: Int?,
    onBack: () -> Unit,
) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainerLowest, shadowElevation = 4.dp) {
        Row(
            modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            IconButton(onClick = onBack, modifier = Modifier.size(TindivoSpacing.touchTarget)) {
                Icon(imageVector = TindivoIcons.ArrowBack, contentDescription = stringResource(R.string.business_back))
            }
            // El título y el contador toman lo que deja «Vaciar»: con letra grande el contador se corta con «…» y
            // «Vaciar» ya no se parte letra por letra.
            Row(modifier = Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.cart_title),
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = 1,
                    modifier = Modifier.semantics { heading() },
                )
                units?.let {
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.padding(start = 8.dp).weight(1f, fill = false),
                    ) {
                        Text(
                            text = pluralStringResource(R.plurals.cart_units, it, it),
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                        )
                    }
                }
            }
        }
    }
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

/** Los platos son el segundo ítem de la lista de [FilledBag], debajo del nombre del negocio. */
private const val LINES_ITEM = 1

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
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerLowest,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        shadowElevation = 12.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier =
                Modifier
                    .navigationBarsPadding()
                    .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (state.gate == ContinueGate.Closed) ClosedNotice(state.closed)
            ContinuePill(
                label = state.buttonLabel(),
                subtotal = state.subtotal,
                gate = state.gate,
                onClick = buttonAction(state.gate, actions, onGoToIssue),
            )
        }
    }
}

/** «Cerrado · abre hoy a las 19:00. Tu bolsa se queda guardada.»: la misma hora y el mismo texto que la carta. */
@Composable
private fun ClosedNotice(closed: BagClosed?) {
    val pill = closedUntilText(closed?.opensAt, closed?.daysAhead ?: 0, closed?.opensDay)
    Text(
        text = stringResource(R.string.cart_closed_saved, pill),
        style = MaterialTheme.typography.bodyLarge,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(horizontal = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
    )
}

/**
 * La píldora: «Continuar →» y el subtotal en su cápsula oscura. La cápsula solo sale cuando se puede continuar; con un
 * importe roto dice «—», nunca un total parcial.
 */
@Composable
private fun ContinuePill(
    label: String,
    subtotal: String,
    gate: ContinueGate,
    onClick: (() -> Unit)?,
) {
    val enabled = onClick != null
    val showsTotal = gate == ContinueGate.Ready || gate == ContinueGate.UnreadableAmount
    val unavailable = stringResource(R.string.cart_price_unavailable_a11y)
    val description =
        if (showsTotal) "$label, ${if (subtotal == UNAVAILABLE_AMOUNT) unavailable else subtotal}" else label
    Surface(
        onClick = onClick ?: {},
        enabled = enabled,
        shape = CircleShape,
        color = if (enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
        contentColor =
            if (enabled) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
        modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = TindivoSpacing.primaryButtonHeight)
                .clearAndSetSemantics {
                    contentDescription = description
                    role = Role.Button
                    if (!enabled) disabled()
                },
    ) {
        Row(
            // Con letra grande el texto usa dos líneas: el margen evita que toque el borde de la píldora.
            modifier =
                Modifier.padding(
                    start = 24.dp,
                    end = if (showsTotal) 8.dp else 24.dp,
                    top = 6.dp,
                    bottom = 6.dp,
                ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // «Continuar →» toma lo que deja el subtotal: el monto nunca se corta; con letra grande, el texto sí («…»).
            Row(modifier = Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = if (gate == ContinueGate.Ready) 1 else 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (gate == ContinueGate.Ready) {
                    Icon(
                        imageVector = TindivoIcons.ArrowForward,
                        contentDescription = null,
                        modifier = Modifier.padding(start = 8.dp).size(20.dp),
                    )
                }
            }
            if (showsTotal) SubtotalCapsule(subtotal)
        }
    }
}

@Composable
private fun SubtotalCapsule(subtotal: String) {
    Box(
        modifier =
            Modifier
                .padding(start = 8.dp)
                .heightIn(min = 40.dp)
                .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.28f), CircleShape)
                .padding(horizontal = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text = subtotal, style = MaterialTheme.typography.titleLarge, maxLines = 1, softWrap = false)
    }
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
        contentPadding = PaddingValues(TindivoSpacing.screen),
        verticalArrangement = Arrangement.spacedBy(TindivoSpacing.screen),
    ) {
        item { BusinessLine(name = state.businessName) }
        item {
            TindivoCard(modifier = Modifier.fillMaxWidth()) {
                // Una sola tarjeta, como el tablero; `key` da a cada plato su identidad (la de `items(key = …)`), así
                // que quitar uno no le pasa su estado al siguiente.
                state.lines.forEachIndexed { index, line ->
                    key(line.signature) {
                        if (index > 0) {
                            HorizontalDivider(
                                modifier = Modifier.padding(horizontal = 14.dp),
                                color = MaterialTheme.colorScheme.outlineVariant,
                            )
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
            }
        }
        item { AddMorePill(businessName = state.businessName, onClick = { actions.onAddMore(state.businessId) }) }
        bagNotice(state.gate)?.let { notice -> item { BagNotice(text = stringResource(notice)) } }
        item { TotalsCard(subtotal = state.subtotal) }
        // Destructivo y poco frecuente: al final, como texto, y con confirmación antes de vaciar.
        item {
            TindivoTextButton(
                text = stringResource(R.string.cart_clear),
                onClick = onClear,
                modifier = Modifier.fillMaxWidth(),
                destructive = true,
                icon = TindivoIcons.Delete,
            )
        }
    }
}

@Composable
private fun BusinessLine(name: String) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
    ) {
        RoundIcon(TindivoIcons.ShoppingBag, size = 44.dp)
        Text(
            text = name,
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.semantics { heading() },
        )
    }
}

@Composable
private fun RoundIcon(
    icon: ImageVector,
    size: Dp = 40.dp,
) {
    Box(
        modifier = Modifier.size(size).background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = TindivoColors.brandText,
            modifier = Modifier.size(20.dp),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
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
        modifier = modifier.fillMaxWidth().background(background).padding(14.dp),
        horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
    ) {
        // La foto que se guardó al agregar el plato; sin ella (o mientras carga) va el isotipo sobre crema.
        DishPhoto(
            imageUrl = line.imageUrl,
            shape = RoundedCornerShape(14.dp),
            markWidth = 40.dp,
            modifier = Modifier.size(72.dp),
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = line.name,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                AmountText(text = line.total, style = MaterialTheme.typography.bodyLarge, bold = true)
            }
            line.issue?.let { issue ->
                Text(
                    text = stringResource(issue.textRes()),
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            if (line.options.isNotEmpty() || line.note != null) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    line.options.forEach {
                        Chip(
                            text = stringResource(R.string.cart_option, it.group, it.option),
                            container = MaterialTheme.colorScheme.surfaceVariant,
                            content = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    line.note?.let {
                        Chip(
                            text = stringResource(R.string.cart_line_note, it),
                            container = MaterialTheme.colorScheme.primaryContainer,
                            content = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                    }
                }
            }
            QuantityControls(line = line, bag = bag, actions = actions)
        }
    }
}

/** El plato al que llevó el botón: un fondo rojo muy suave, para que su aviso se siga leyendo. */
private const val HIGHLIGHT_ALPHA = 0.08f

@Composable
private fun Chip(
    text: String,
    container: Color,
    content: Color,
) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        fontWeight = FontWeight.SemiBold,
        color = content,
        modifier = Modifier.background(container, CircleShape).padding(horizontal = 10.dp, vertical = 4.dp),
    )
}

@Composable
private fun QuantityControls(
    line: CartLineUi,
    bag: BagRef,
    actions: CartActions,
) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(
            modifier =
                Modifier
                    .height(TindivoSpacing.touchTarget)
                    .background(MaterialTheme.colorScheme.surfaceContainerLowest, CircleShape)
                    .border(TindivoBorder.subtle, CircleShape),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (line.minusRemoves) {
                // Con una sola unidad el «−» es un tacho: quita el plato, y por eso «Quitar» ya no hace falta.
                IconButton(
                    onClick = { actions.onRemove(bag, line.signature) },
                    modifier = Modifier.size(TindivoSpacing.touchTarget),
                ) {
                    Icon(
                        TindivoIcons.Delete,
                        contentDescription = stringResource(R.string.cart_line_remove, line.name),
                        tint = MaterialTheme.colorScheme.error,
                    )
                }
            } else {
                IconButton(
                    onClick = { actions.onChangeQuantity(bag, line.signature, -1) },
                    modifier = Modifier.size(TindivoSpacing.touchTarget),
                ) {
                    Icon(TindivoIcons.Remove, contentDescription = stringResource(R.string.cart_line_less, line.name))
                }
            }
            Text(text = line.quantity.toString(), style = MaterialTheme.typography.titleMedium)
            IconButton(
                onClick = { actions.onChangeQuantity(bag, line.signature, 1) },
                enabled = line.canIncrease,
                modifier = Modifier.size(TindivoSpacing.touchTarget),
            ) {
                Icon(TindivoIcons.Add, contentDescription = stringResource(R.string.cart_line_more, line.name))
            }
        }
        Spacer(modifier = Modifier.weight(1f))
        if (!line.minusRemoves) {
            TextButton(
                onClick = { actions.onRemove(bag, line.signature) },
                modifier = Modifier.heightIn(min = TindivoSpacing.touchTarget),
            ) {
                Text(text = stringResource(R.string.cart_remove), fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun AddMorePill(
    businessName: String,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerLowest,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
    ) {
        Row(
            modifier = Modifier.padding(start = 6.dp, end = 16.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
        ) {
            RoundIcon(TindivoIcons.Add)
            Text(
                text = stringResource(R.string.cart_add_more_from, businessName),
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
            )
            Icon(TindivoIcons.ChevronRight, contentDescription = null)
        }
    }
}

/** El aviso de la bolsa cuando no se puede continuar por culpa de la carta, o `null` si no hay. */
private fun bagNotice(gate: ContinueGate): Int? =
    when (gate) {
        ContinueGate.Retry -> R.string.cart_notice_menu_unavailable
        ContinueGate.UnreadableAmount -> R.string.cart_notice_amount_unavailable
        else -> null
    }

@Composable
private fun BagNotice(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.error,
        // Se anuncia al aparecer y otra vez si el reintento vuelve a fallar (el aviso se recompone).
        modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
    )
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

/** Un importe; la raya de «no se puede mostrar» se lee «Precio no disponible». */
@Composable
private fun AmountText(
    text: String,
    style: TextStyle,
    bold: Boolean,
) {
    val unavailable = stringResource(R.string.cart_price_unavailable_a11y)
    Text(
        text = text,
        style = style,
        fontWeight = if (bold) FontWeight.Bold else null,
        modifier = Modifier.semantics { if (text == UNAVAILABLE_AMOUNT) contentDescription = unavailable },
    )
}

@Composable
private fun TotalsCard(subtotal: String) {
    TindivoCard(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(TindivoSpacing.screen), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
            ) {
                RoundIcon(TindivoIcons.Receipt)
                Text(
                    text = stringResource(R.string.cart_subtotal),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                AmountText(text = subtotal, style = MaterialTheme.typography.titleLarge, bold = false)
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(TindivoSpacing.item),
            ) {
                RoundIcon(TindivoIcons.LocalShipping)
                Text(
                    text = stringResource(R.string.cart_shipping_note),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
            }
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
        dismissButton = {
            TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.cart_clear_cancel))
            }
        },
        confirmButton = {
            TextButton(onClick = onConfirm, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.cart_clear_confirm))
            }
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
