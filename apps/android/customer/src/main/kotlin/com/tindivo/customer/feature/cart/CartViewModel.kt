package com.tindivo.customer.feature.cart

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.session.ForAccount
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.openedFor
import com.tindivo.customer.session.signedInAccount
import com.tindivo.customer.support.UNAVAILABLE_AMOUNT
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.launch
import java.io.IOException
import java.time.Duration
import java.time.Instant
import javax.inject.Inject

/** Una opción elegida de un plato, para enseñarla como «Grupo: Opción». */
data class CartOptionUi(
    val group: String,
    val option: String,
)

/** Una línea de la bolsa, ya decidida: los importes son texto para mostrar, nunca para calcular. */
data class CartLineUi(
    val signature: String,
    val name: String,
    val options: List<CartOptionUi>,
    val note: String?,
    val quantity: Int,
    val total: String,
    val canIncrease: Boolean,
    /** La foto del plato tal como se guardó al agregarlo; `null` si no tenía. */
    val imageUrl: String?,
    /** Por qué esta línea no se puede pedir tal cual, según la carta vigente; `null` si está bien o aún no se sabe. */
    val issue: LineIssue? = null,
) {
    /** Con 1 unidad, «−» pasa a ser un tacho que quita el plato (y «Quitar» sale). */
    val minusRemoves: Boolean get() = quantity <= 1
}

/**
 * Qué hace el botón de la bolsa (CUS-CRT-005, CUS-CRT-009): solo avanza al pago con [Ready]; en cualquier otro caso dice
 * por qué no y, si hay algo que hacer, lleva a hacerlo.
 */
enum class ContinueGate {
    Ready,

    /** Aún no responde la carta: «Cargando…». */
    Validating,

    /** La carta no respondió: «Reintentar». */
    Retry,

    /** Hay líneas que ya no se pueden pedir: el botón lleva a la primera y no se avanza hasta quitarlas. */
    InvalidLines,

    /** Hay una línea con un importe que no se puede mostrar: «—» y no se avanza hasta quitarla. */
    UnreadableAmount,

    /** El negocio pasó a modo catálogo: solo recibe pedidos por WhatsApp. */
    CatalogOnly,

    /** El negocio está cerrado ahora: se dice cuándo abre y se ofrecen otros, con la bolsa guardada. */
    Closed,
}

/**
 * La bolsa que la persona tiene a la vista: la cuenta para la que se abrió ([viewer]; `null`, un invitado) y su huella.
 * Cada toque la lleva hasta la escritura: lo que tocó A nunca cambia la bolsa de B, aunque B entre antes de guardarse.
 */
data class BagRef(
    val viewer: String?,
    val fingerprint: String,
) {
    override fun toString(): String = "BagRef(***)"
}

sealed interface CartUiState {
    /** Aún no se leyó lo guardado: no se enseña «vacía» por un instante. */
    data object Loading : CartUiState

    data object Empty : CartUiState

    data class Filled(
        val bag: BagRef,
        val businessId: String,
        val businessName: String,
        val lines: List<CartLineUi>,
        val subtotal: String,
        val gate: ContinueGate = ContinueGate.Ready,
        /** Con [ContinueGate.Closed]: cuándo abre. */
        val closed: BagClosed? = null,
    ) : CartUiState {
        /** Todo lo que impide pedir es un plato agotado: solo entonces «quita lo agotado» es toda la verdad. */
        val onlySoldOut: Boolean
            get() =
                lines.mapNotNull { it.issue }.let {
                    it.isNotEmpty() &&
                        it.all { issue -> issue == LineIssue.SoldOut }
                }
    }
}

/** La bolsa para enseñársela a [viewer], la cuenta para la que se abrió (`null`, un invitado). */
internal fun Cart?.toUi(viewer: String?): CartUiState {
    if (this == null || isEmpty()) return CartUiState.Empty
    return CartUiState.Filled(
        bag = BagRef(viewer, fingerprint()),
        businessId = businessId,
        businessName = businessName,
        lines =
            lines.map { line ->
                CartLineUi(
                    signature = line.signature,
                    name = line.name,
                    options = line.modifiers.map { CartOptionUi(it.groupName, it.optionName) },
                    note = line.note,
                    quantity = line.quantity,
                    total = requireAmountText(line.total),
                    canIncrease = line.quantity < MAX_QUANTITY,
                    imageUrl = line.imageUrl,
                )
            },
        subtotal = requireAmountText(subtotal),
    )
}

/** El resultado de pedir la carta del negocio de la bolsa. */
internal sealed interface MenuCheck {
    data class Loading(
        val businessId: String?,
    ) : MenuCheck

    data class Failed(
        val businessId: String,
    ) : MenuCheck

    data class Ready(
        val businessId: String,
        val menu: CartMenu,
        /** Cuándo se leyó. */
        val readAt: Instant,
    ) : MenuCheck
}

/**
 * Valida la bolsa contra la carta vigente [check] en el instante [now] (CUS-CRT-005, CUS-CRT-009): marca cada línea
 * inválida con su motivo, pone «—» donde un importe no se puede mostrar y decide [ContinueGate]. Sin carta, la bolsa se
 * ve tal cual y «Continuar» no avanza.
 */
internal fun CartUiState.checkedAgainst(
    cart: Cart?,
    check: MenuCheck,
    now: Instant,
): CartUiState {
    if (this !is CartUiState.Filled || cart == null) return this
    val ready = (check as? MenuCheck.Ready)?.takeIf { it.businessId.equals(cart.businessId, ignoreCase = true) }
    if (ready == null) {
        val failed = check is MenuCheck.Failed && check.businessId.equals(cart.businessId, ignoreCase = true)
        return copy(gate = if (failed) ContinueGate.Retry else ContinueGate.Validating)
    }
    val issues = validateCart(cart, ready.menu, now)
    val checkedLines =
        lines.map { line ->
            val issue = issues[line.signature]
            line.copy(
                issue = issue,
                total = if (issue == LineIssue.PriceUnavailable) UNAVAILABLE_AMOUNT else line.total,
            )
        }
    val unreadable = issues.values.any { it == LineIssue.PriceUnavailable }
    val closed = ready.menu.closedAt(now)
    val gate =
        when {
            ready.menu.catalogOnly -> ContinueGate.CatalogOnly
            closed != null -> ContinueGate.Closed
            unreadable -> ContinueGate.UnreadableAmount
            issues.isNotEmpty() -> ContinueGate.InvalidLines
            else -> ContinueGate.Ready
        }
    return copy(
        lines = checkedLines,
        subtotal = if (unreadable) UNAVAILABLE_AMOUNT else subtotal,
        gate = gate,
        closed = closed,
    )
}

@HiltViewModel
class CartViewModel
    @Inject
    constructor(
        private val store: CartStore,
        private val sessionStore: SessionStore,
        private val menuSource: CartMenuSource,
        private val clock: ServerClock,
    ) : ViewModel() {
        private val menu = MutableStateFlow<MenuCheck>(MenuCheck.Loading(null))
        private var menuJob: Job? = null
        private var rereadJob: Job? = null

        /** Cuántas veces se volvió a ver la pantalla ([onShown]). */
        private val shown = MutableStateFlow(0)

        // La carta con la que se valida, otra vez cada vez que la hora puede cambiar lo que dice. Solo corre con la
        // pantalla a la vista: es parte de lo que [cached] observa.
        @OptIn(ExperimentalCoroutinesApi::class)
        private val checks: Flow<MenuCheck> =
            combine(menu, clock.corrections, shown) { check, _, _ -> check }.transformLatest { check ->
                emit(check)
                if (check is MenuCheck.Ready) followClock(check)
            }

        // Lo que se guarda en caché lleva el sello de la cuenta, y `replayExpirationMillis = 0` suelta la copia al quedarse
        // sin suscriptores. Lo que se publica ([state]) abre el sello con la cuenta vigente en cada entrega, también la
        // repetición al volver a suscribirse dentro de los 5 s.
        private val cached: StateFlow<ForAccount<CartUiState>?> =
            combine(store.cart, checks) { sealed, check ->
                sealed.mapWithViewer { viewer, cart ->
                    cart.toUi(viewer).checkedAgainst(cart, check, clock.instant())
                }
            }.stateIn(
                viewModelScope,
                SharingStarted.WhileSubscribed(STOP_TIMEOUT_MILLIS, replayExpirationMillis = 0),
                null,
            )

        val state: StateFlow<CartUiState> =
            cached.openedFor(sessionStore.state, CartUiState.Loading) { it }

        init {
            // La validación no se guarda: se pide la carta al abrir la bolsa y cuando cambia el negocio de la bolsa.
            viewModelScope.launch {
                store.cart
                    .map { it.openFor(sessionStore.state.value.signedInAccount()) }
                    .map { cart -> cart?.takeUnless { it.isEmpty() }?.businessId }
                    .distinctUntilChanged()
                    .collect { businessId -> if (businessId != null) loadMenu(businessId) else resetMenu() }
            }
        }

        /**
         * La pantalla se ve. Si es otra vez (se volvió a la app o a la bolsa), la carta pudo cambiar: se relee una vez, sin
         * quitar la que se ve. Al abrirla no hace falta, que se acaba de pedir. Y con el celular dormido la espera no
         * corre, así que la hora se mira de nuevo.
         */
        fun onShown() {
            if (shown.value > 0) reread()
            shown.value++
        }

        /**
         * Vuelve a pedir la carta sin «Cargando…»: si llega, reemplaza a la que había; si no, todo se queda como estaba. Una
         * lectura a la vez. `null` si la primera carta aún no responde: ya se está pidiendo.
         */
        private fun reread(): Job? {
            rereadJob?.takeIf { it.isActive }?.let { return it }
            val current = menu.value
            val businessId =
                when (current) {
                    is MenuCheck.Loading -> return null
                    is MenuCheck.Failed -> current.businessId
                    is MenuCheck.Ready -> current.businessId
                }
            return viewModelScope
                .launch {
                    val fresh = menuSource.menuOf(businessId) as? CartMenuResult.Found
                    if (fresh != null) {
                        menu.compareAndSet(current, MenuCheck.Ready(businessId, fresh.menu, clock.instant()))
                    }
                }.also { rereadJob = it }
        }

        /**
         * Espera hasta la próxima apertura, cierre o franja de [check] y la vuelve a emitir justo entonces. Es una sola
         * espera hasta ese momento, no un sondeo; si lo que se ve no cambia, no se publica nada.
         */
        private suspend fun FlowCollector<MenuCheck>.followClock(check: MenuCheck.Ready) {
            var replaced = rereadAtOpening(check)
            var wait = millisUntilChange(check.menu)
            while (!replaced && wait != null) {
                delay(wait)
                replaced = rereadAtOpening(check)
                if (!replaced) emit(check)
                wait = millisUntilChange(check.menu)
            }
        }

        // Hacia arriba: despertar un instante antes de la hora no serviría de nada.
        private fun millisUntilChange(menu: CartMenu): Long? {
            val now = clock.instant()
            return menu.nextChange(now)?.let { Duration.between(now, it).plusNanos(NANOS_ROUND_UP).toMillis() }
        }

        /**
         * Ya es hora de abrir y la carta es de antes, cuando nadie había confirmado que hoy atiende: se lee una vez más,
         * sin mostrar «Cargando…», para saber si ya lo confirmaron. Dice si llegó otra; con esa se vuelve a empezar.
         */
        private suspend fun rereadAtOpening(check: MenuCheck.Ready): Boolean {
            val waitedToOpen =
                check.menu.closedAt(clock.instant())?.notConfirmed == true &&
                    check.menu.closedAt(check.readAt)?.notConfirmed == false
            if (waitedToOpen) reread()?.join()
            return menu.value !== check
        }

        /** «Reintentar»: vuelve a pedir la carta y, al responder, la validación se repite. */
        fun retry() {
            val failed = menu.value as? MenuCheck.Failed ?: return
            loadMenu(failed.businessId)
        }

        private fun resetMenu() {
            menuJob?.cancel()
            rereadJob?.cancel()
            menu.value = MenuCheck.Loading(null)
        }

        private fun loadMenu(businessId: String) {
            menuJob?.cancel()
            rereadJob?.cancel()
            menu.value = MenuCheck.Loading(businessId)
            menuJob =
                viewModelScope.launch {
                    menu.value =
                        when (val result = menuSource.menuOf(businessId)) {
                            is CartMenuResult.Found -> MenuCheck.Ready(businessId, result.menu, clock.instant())
                            CartMenuResult.Unavailable -> MenuCheck.Failed(businessId)
                        }
                }
        }

        /** Suma o resta una unidad a la línea de [bag], la bolsa que se ve; se queda dentro de 1..[MAX_QUANTITY]. */
        fun changeQuantity(
            bag: BagRef,
            signature: String,
            delta: Int,
        ) = launchStore { store.changeQuantity(signature, delta, bag.viewer) }

        fun remove(
            bag: BagRef,
            signature: String,
        ) = launchStore { store.remove(signature, bag.viewer) }

        /** Vacía [bag], la que la persona aceptó vaciar; si ya es otra, no toca nada. */
        fun clear(bag: BagRef) = launchStore { store.clear(bag.viewer, bag.fingerprint) }

        // Si no se puede escribir en el teléfono, la bolsa se queda como estaba y la pantalla sigue mostrándola.
        private fun launchStore(block: suspend () -> Unit) {
            viewModelScope.launch {
                try {
                    block()
                } catch (ignored: IOException) {
                    // La bolsa que se ve es la que está guardada: no hay nada que deshacer.
                }
            }
        }

        private companion object {
            const val STOP_TIMEOUT_MILLIS = 5_000L
            const val NANOS_ROUND_UP = 999_999L
        }
    }
