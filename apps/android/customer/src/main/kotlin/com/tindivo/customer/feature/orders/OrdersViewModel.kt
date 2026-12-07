package com.tindivo.customer.feature.orders

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.core.network.AccountMismatchException
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.CustomerRepository
import com.tindivo.core.network.generated.model.ListCustomerOrders200ResponseData
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.error.isUnauthorized
import com.tindivo.customer.error.reportIfUpgradeRequired
import com.tindivo.customer.feature.isStale
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.SessionWatch
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Clock
import java.time.Instant
import javax.inject.Inject

internal sealed interface OrdersUiState {
    data object Loading : OrdersUiState

    /** La persona aún no ha hecho ningún pedido. */
    data object Empty : OrdersUiState

    /**
     * [canLoadMore] hay otra página (el servidor mandó `nextCursor`); [loadingMore] se está pidiendo;
     * [loadMoreFailed] la última petición de más falló y se puede volver a intentar sin perder lo ya cargado.
     */
    data class Loaded(
        val items: List<OrderCardUi>,
        val canLoadMore: Boolean,
        val loadingMore: Boolean = false,
        val loadMoreFailed: Boolean = false,
        /** Se está pidiendo la primera página otra vez: la lista de antes sigue a la vista. */
        val refreshing: Boolean = false,
    ) : OrdersUiState

    data class Failed(
        val error: AppError,
    ) : OrdersUiState

    /** La sesión se cerró (la persona salió, o el servidor ya no la reconoce): la pantalla vuelve al inicio. */
    data object LoggedOut : OrdersUiState
}

/**
 * CUS-REV-001: la pregunta de la reseña puede salir en el historial solo cuando ya cargó y ningún pedido sigue activo
 * (nunca junto al banner de un pedido en curso).
 */
internal fun OrdersUiState.allowsReviewPrompt(): Boolean =
    this is OrdersUiState.Loaded && items.none { it.phase is OrderPhase.Active }

/** El historial de pedidos del cliente, de 20 en 20 con el cursor que manda la API. */
@HiltViewModel
internal class OrdersViewModel
    @Inject
    constructor(
        private val customer: CustomerRepository,
        private val sessionStore: SessionStore,
        private val configService: ConfigService,
        private val clock: Clock,
    ) : ViewModel() {
        private val _state = MutableStateFlow<OrdersUiState>(OrdersUiState.Loading)
        val state: StateFlow<OrdersUiState> = _state.asStateFlow()

        private var loadJob: Job? = null
        private var nextCursor: String? = null
        private var lastLoadedAt: Instant? = null

        /** Ya se pidió una página más: la recarga en silencio solo trae la primera y borraría las demás. */
        private var paged = false

        /**
         * La cuenta con la que se abrió la pantalla, leída al construirla y no dentro de la corrutina de cada carga: cada
         * petición va atada a ella y, sin cuenta, no se pide nada. Si la sesión cambia antes de que una carga arranque,
         * la petición no sale con el token de la cuenta nueva (vuelve [AccountMismatchException]).
         */
        private val accountId: String? = (sessionStore.state.value as? SessionState.SignedIn)?.userId

        init {
            val watch = SessionWatch()
            viewModelScope.launch {
                sessionStore.state.collect {
                    if (watch.ended(it)) {
                        // La carga en curso es de la sesión cerrada: se cancela y su respuesta no se publica.
                        loadJob?.cancel()
                        _state.value = OrdersUiState.LoggedOut
                    }
                }
            }
            refresh()
        }

        /** Vuelve a pedir la primera página. Si ya hay una carga en curso o la sesión se cerró, no lanza otra. */
        fun refresh() {
            if (loadJob?.isActive == true || _state.value is OrdersUiState.LoggedOut) return
            val account = accountId
            if (account == null) {
                _state.value = OrdersUiState.LoggedOut
                return
            }
            // Con algo ya a la vista (lista o «sin pedidos») se recarga en silencio: nada de pantalla de carga.
            val previous = _state.value.takeIf { it is OrdersUiState.Loaded || it is OrdersUiState.Empty }
            _state.value =
                when (previous) {
                    is OrdersUiState.Loaded -> previous.copy(refreshing = true, loadMoreFailed = false)
                    null -> OrdersUiState.Loading
                    else -> previous
                }
            loadJob = viewModelScope.launch { onFirstPage(customer.orders(null, account), account, previous) }
        }

        /**
         * Al volver a la pestaña: recarga en silencio si lo cargado es viejo (o nunca cargó bien). Si la persona ya
         * paginó, la primera página se mezcla con lo que tenía ([mergeFirstPage]): las tarjetas en curso se actualizan y
         * las páginas de más abajo se conservan. Si ya hay una carga en curso (la primera entrada) no lanza otra.
         */
        fun refreshIfStale() {
            if (isStale(lastLoadedAt, clock.instant())) refresh()
        }

        /**
         * Pide la página siguiente. Sin `nextCursor`, o con una petición de más en curso, no hace nada. Lo decide el
         * estado y no `loadJob`: la carga anterior publica `Loaded` y termina después, y en ese hueco un toque se perdía.
         */
        fun loadMore() {
            val current = _state.value as? OrdersUiState.Loaded ?: return
            val account = accountId ?: return
            // Con una recarga en curso no se pide más: pisaría `loadJob` y el cursor.
            if (!current.canLoadMore || current.loadingMore || current.refreshing) return
            _state.value = current.copy(loadingMore = true, loadMoreFailed = false)
            val cursor = nextCursor
            loadJob = viewModelScope.launch { onNextPage(current, customer.orders(cursor, account), account) }
        }

        private suspend fun onFirstPage(
            result: ApiResult<ListCustomerOrders200ResponseData>,
            account: String,
            previous: OrdersUiState? = null,
        ) {
            when (result) {
                is ApiResult.Success -> {
                    val page = result.data.toPageUi(clock.instant())
                    if (page == null) {
                        settle(OrdersUiState.Failed(unreadableOrderError()))
                    } else {
                        lastLoadedAt = clock.instant()
                        if (paged && previous is OrdersUiState.Loaded) {
                            // El cursor y `canLoadMore` siguen siendo los de la página más profunda ya cargada.
                            settle(mergeFirstPage(previous, page.items))
                        } else {
                            nextCursor = page.nextCursor
                            paged = false
                            settle(
                                if (page.items.isEmpty() && page.nextCursor == null) {
                                    OrdersUiState.Empty
                                } else {
                                    OrdersUiState.Loaded(page.items, canLoadMore = page.nextCursor != null)
                                },
                            )
                        }
                    }
                }

                is ApiResult.Failure -> {
                    onFailure(result.error, account)?.let { error ->
                        // Una recarga que falla no tira lo que ya se veía.
                        settle(
                            when (previous) {
                                is OrdersUiState.Loaded -> previous.copy(refreshing = false)
                                null -> OrdersUiState.Failed(error)
                                else -> previous
                            },
                        )
                    }
                }
            }
        }

        /** La primera página recién traída, y debajo lo que ya estaba cargado sin repetir ningún pedido. */
        private fun mergeFirstPage(
            previous: OrdersUiState.Loaded,
            fresh: List<OrderCardUi>,
        ): OrdersUiState.Loaded {
            val freshIds = fresh.map { it.id }.toSet()
            return previous.copy(
                items = fresh + previous.items.filterNot { it.id in freshIds },
                refreshing = false,
                loadMoreFailed = false,
            )
        }

        private suspend fun onNextPage(
            before: OrdersUiState.Loaded,
            result: ApiResult<ListCustomerOrders200ResponseData>,
            account: String,
        ) {
            when (result) {
                is ApiResult.Success -> {
                    val page = result.data.toPageUi(clock.instant())
                    if (page == null) {
                        settle(OrdersUiState.Failed(unreadableOrderError()))
                    } else {
                        nextCursor = page.nextCursor
                        paged = true
                        settle(OrdersUiState.Loaded(before.items + page.items, canLoadMore = page.nextCursor != null))
                    }
                }

                // Un fallo de red al pedir más no tira lo ya cargado: el botón vuelve y avisa que falló. Una respuesta
                // que no se pudo leer sí lo tira, igual que un importe ilegible.
                is ApiResult.Failure -> {
                    onFailure(result.error, account)?.let { error ->
                        settle(
                            if (error.keepsShownOrders()) {
                                before.copy(loadingMore = false, loadMoreFailed = true)
                            } else {
                                OrdersUiState.Failed(error)
                            },
                        )
                    }
                }
            }
        }

        /**
         * Avisa de un 426 y, ante un 401, cierra la sesión de [account], la cuenta que hizo la petición; devuelve el error
         * si la pantalla debe mostrarlo.
         */
        private suspend fun onFailure(
            error: AppError,
            account: String,
        ): AppError? {
            configService.reportIfUpgradeRequired(error)
            if (error is AppError.Network && error.cause is AccountMismatchException) {
                // La sesión ya es de otra cuenta: no salió nada. Se cierra sin cerrar la sesión nueva ni dejar lo cargado.
                _state.value = OrdersUiState.LoggedOut
                return null
            }
            if (!error.isUnauthorized()) return error
            // Pasó por el refresco y el servidor sigue sin reconocer la sesión: se cierra aquí también. El cierre cancela
            // esta misma carga: que no corte a medias el borrado de la sesión. Es `signOutIf`: espera el candado del
            // almacén y, si mientras tanto entró otra cuenta, no la cierra.
            withContext(NonCancellable) { sessionStore.signOutIf(account) }
            _state.value = OrdersUiState.LoggedOut
            return null
        }

        /** Una respuesta que llega después de cerrar la sesión no deshace el cierre. */
        private fun settle(next: OrdersUiState) {
            if (_state.value !is OrdersUiState.LoggedOut) _state.value = next
        }
    }
