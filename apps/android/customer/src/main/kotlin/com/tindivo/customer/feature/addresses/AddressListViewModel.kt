package com.tindivo.customer.feature.addresses

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.core.network.AccountMismatchException
import com.tindivo.core.network.AddressRepository
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.generated.model.UpdateCustomerAddressRequest
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.error.isUnauthorized
import com.tindivo.customer.error.reportIfUpgradeRequired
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
import java.util.UUID
import javax.inject.Inject

internal sealed interface AddressListUiState {
    data object Loading : AddressListUiState

    /** Todavía no guardó ninguna: «Añade tu primera dirección». */
    data object Empty : AddressListUiState

    /** [busy] hay un cambio en curso (hacer predeterminada); [actionFailed] el último cambio falló y la lista sigue. */
    data class Loaded(
        val items: List<AddressUi>,
        val busy: Boolean = false,
        val actionFailed: AppError? = null,
    ) : AddressListUiState

    data class Failed(
        val error: AppError,
    ) : AddressListUiState

    /** La sesión se cerró (la persona salió, o el servidor ya no la reconoce): la pantalla vuelve atrás. */
    data object LoggedOut : AddressListUiState
}

/** La libreta de direcciones del cliente. La regla de la predeterminada es la del servidor: aquí solo se le pide. */
@HiltViewModel
internal class AddressListViewModel
    @Inject
    constructor(
        private val addresses: AddressRepository,
        private val sessionStore: SessionStore,
        private val configService: ConfigService,
    ) : ViewModel() {
        private val _state = MutableStateFlow<AddressListUiState>(AddressListUiState.Loading)
        val state: StateFlow<AddressListUiState> = _state.asStateFlow()

        private var job: Job? = null

        /** Llegó un aviso de que la libreta cambió mientras había una llamada en curso: lo que ella traiga ya es viejo. */
        private var stale = false

        private val loggedOut get() = _state.value is AddressListUiState.LoggedOut

        /** La cuenta con la que se abrió la pantalla: cada llamada va atada a ella y, sin cuenta, no se llama. */
        private val accountId: String? = (sessionStore.state.value as? SessionState.SignedIn)?.userId

        init {
            val watch = SessionWatch()
            viewModelScope.launch {
                sessionStore.state.collect {
                    if (watch.ended(it)) {
                        job?.cancel()
                        _state.value = AddressListUiState.LoggedOut
                    }
                }
            }
            refresh()
        }

        /**
         * Vuelve a pedir la libreta. Con una llamada en curso no lanza otra: recuerda que lo que traiga ya es viejo y,
         * al terminar, lee de nuevo. Con la sesión cerrada no hace nada.
         */
        fun refresh(quiet: Boolean = false) {
            if (loggedOut) return
            if (job?.isActive == true) {
                stale = true
                return
            }
            val account = accountId
            if (account == null) {
                _state.value = AddressListUiState.LoggedOut
                return
            }
            // `quiet`: al volver a una pantalla que ya mostraba la libreta, se queda lo de antes hasta que llegue lo nuevo.
            val showing = _state.value
            if (!quiet || (showing !is AddressListUiState.Loaded && showing !is AddressListUiState.Empty)) {
                _state.value = AddressListUiState.Loading
            }
            job = viewModelScope.launch { load(account) }
        }

        /** Pide al servidor que [id] sea la predeterminada; él despeja la anterior. Un segundo toque mientras tanto no hace nada. */
        fun makeDefault(id: UUID) {
            val current = _state.value as? AddressListUiState.Loaded ?: return
            val account = accountId ?: return
            if (job?.isActive == true || current.items.firstOrNull { it.id == id }?.isDefault != false) return
            _state.value = current.copy(busy = true, actionFailed = null)
            job =
                viewModelScope.launch {
                    when (val result = addresses.update(id, UpdateCustomerAddressRequest(isDefault = true), account)) {
                        is ApiResult.Success -> {
                            load(account)
                        }

                        is ApiResult.Failure -> {
                            // El servidor es la verdad: tras un fallo no se adivina quién quedó predeterminada.
                            onFailure(result.error, account)?.let {
                                settle(current.copy(busy = false, actionFailed = it))
                            }
                            // Si la libreta cambió mientras tanto, se lee la nueva en vez de dejar la de antes.
                            if (stale && !loggedOut) load(account)
                        }
                    }
                }
        }

        /**
         * Lee la libreta y la publica. Si mientras tanto llegó un aviso de cambio ([stale]), lo leído ya es viejo, sea
         * una lista o un error: no se publica y se vuelve a leer, hasta que una lectura termine sin avisos nuevos.
         */
        private suspend fun load(account: String) {
            if (loggedOut) return
            stale = false
            var result = addresses.list(account)
            while (stale && !loggedOut) {
                stale = false
                result = addresses.list(account)
            }
            when (result) {
                is ApiResult.Success -> {
                    val items = result.data.items.map { it.toUi() }
                    settle(if (items.isEmpty()) AddressListUiState.Empty else AddressListUiState.Loaded(items))
                }

                is ApiResult.Failure -> {
                    onFailure(result.error, account)?.let { settle(AddressListUiState.Failed(it)) }
                }
            }
        }

        /**
         * Avisa de un 426 y, ante un 401 de una llamada de [account], cierra la sesión de esa cuenta; devuelve el error si
         * la pantalla debe mostrarlo.
         */
        private suspend fun onFailure(
            error: AppError,
            account: String,
        ): AppError? {
            configService.reportIfUpgradeRequired(error)
            if (error is AppError.Network && error.cause is AccountMismatchException) {
                // La sesión ya es de otra cuenta: no salió nada. Se cierra sin cerrar la sesión nueva.
                _state.value = AddressListUiState.LoggedOut
                return null
            }
            if (!error.isUnauthorized()) return error
            // El cierre cancela esta misma llamada: que no corte a medias el borrado de la sesión. Es `signOutIf`: espera
            // el candado del almacén y, si mientras tanto entró otra cuenta, no la cierra.
            withContext(NonCancellable) { sessionStore.signOutIf(account) }
            _state.value = AddressListUiState.LoggedOut
            return null
        }

        /** Una respuesta que llega después de cerrar la sesión no deshace el cierre. */
        private fun settle(next: AddressListUiState) {
            if (_state.value !is AddressListUiState.LoggedOut) _state.value = next
        }
    }
