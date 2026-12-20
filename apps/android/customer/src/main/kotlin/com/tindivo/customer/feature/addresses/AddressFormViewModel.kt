package com.tindivo.customer.feature.addresses

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.core.network.AccountMismatchException
import com.tindivo.core.network.AddressRepository
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.CatalogRepository
import com.tindivo.core.network.generated.model.CreateCustomerAddressRequest
import com.tindivo.core.network.generated.model.CreateOrderRequestCoordinates
import com.tindivo.core.network.generated.model.ListCustomerAddresses200ResponseDataItemsInner
import com.tindivo.core.network.generated.model.UpdateCustomerAddressRequest
import com.tindivo.core.network.generated.model.UpdateCustomerAddressRequestCoordinates
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.error.isNotFound
import com.tindivo.customer.error.isUnauthorized
import com.tindivo.customer.error.reportIfUpgradeRequired
import com.tindivo.customer.feature.SheetClose
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.SessionWatch
import com.tindivo.customer.support.LocationPermission
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

/** Cómo terminó el formulario; la pantalla vuelve atrás al verlo. */
internal sealed interface FormOutcome {
    /** Guardó. [id] es el de la dirección que devolvió el servidor: la nueva, en un alta. */
    data class Saved(
        val id: String,
    ) : FormOutcome

    data object Deleted : FormOutcome

    data object LoggedOut : FormOutcome
}

internal data class AddressFormState(
    val loading: Boolean = true,
    val loadError: AppError? = null,
    /** Nulo = alta. */
    val editingId: UUID? = null,
    val label: String = ADDRESS_LABELS.first(),
    val line: String = "",
    val reference: String = "",
    /** El punto elegido en el mapa. Nulo = nadie lo ha marcado (o la dirección vieja nunca tuvo uno confirmado). */
    val point: GeoPoint? = null,
    /**
     * La precisión en metros de la lectura del GPS que dio [point]; nula si lo marcó la persona a mano (al arrastrar el
     * mapa se anula) o el proveedor no la dio. Viaja al guardar como `accuracyM` (CUS-ADR-001, CA-ADR-06).
     */
    val accuracyM: Float? = null,
    /** Lo más impreciso que se acepta de una lectura (`location_validation.maxAccuracyM`); 30 m si la configuración no llega. */
    val maxAccuracyM: Float = DEFAULT_MAX_ACCURACY_M,
    /** Buscando la calle del punto en el geocodificador (el campo muestra un esqueleto). */
    val suggesting: Boolean = false,
    /** La calle del campo vino del geocodificador y la persona aún no la tocó. */
    val lineSuggested: Boolean = false,
    /** El geocodificador solo dio la localidad: se pide escribir la calle. */
    val localityOnly: String? = null,
    val makeDefault: Boolean = false,
    /** Ya es la predeterminada, o es la primera dirección: el servidor la deja predeterminada y no hay interruptor. */
    val hideDefaultSwitch: Boolean = false,
    val area: CoverageArea = CoverageArea.Fallback,
    val saving: Boolean = false,
    val confirmingDelete: Boolean = false,
    val deleting: Boolean = false,
    val saveError: AppError? = null,
    val outcome: FormOutcome? = null,
    /** El [outcome] de un guardado o un borrado ya se entregó a la hoja del checkout ([AddressFormViewModel.takeResult]). */
    val delivered: Boolean = false,
    /** «Usar mi ubicación»: si hay GPS, si está buscando y qué pasó la última vez. */
    val locate: LocateState = LocateState(),
) {
    val missing: MissingField? get() = missingField(point, line, reference, area)
    val busy: Boolean get() = saving || deleting
    val canSave: Boolean get() = !loading && loadError == null && !busy && missing == null

    /** La lectura del GPS fue peor de lo que pide la configuración: se avisa y se pide revisar el pin. */
    val imprecise: Boolean get() = isImprecise(accuracyM, maxAccuracyM)
}

/** El punto (y la precisión de su lectura) de antes de abrir el mapa desde «Cambiar». */
private data class PointSnapshot(
    val point: GeoPoint?,
    val accuracyM: Float?,
)

/** Aplica lo que contestó el geocodificador al campo de la calle. Con algo ya escrito por la persona, no se toca. */
internal fun AddressFormState.withSuggestion(suggestion: StreetSuggestion): AddressFormState {
    val free = line.isBlank() || lineSuggested
    if (!free) return copy(suggesting = false)
    return when (suggestion) {
        is StreetSuggestion.Street -> {
            copy(suggesting = false, line = suggestion.line, lineSuggested = true, localityOnly = null)
        }

        is StreetSuggestion.LocalityOnly -> {
            copy(suggesting = false, line = "", lineSuggested = false, localityOnly = suggestion.locality)
        }

        StreetSuggestion.None -> {
            copy(suggesting = false)
        }
    }
}

/**
 * El formulario de alta y edición. El servidor decide la predeterminada; aquí solo se le pide `isDefault: true`.
 * Qué dirección se edita llega al crearlo ([Factory]): la ruta de Mi cuenta y la hoja del checkout pasan el mismo dato.
 */
@HiltViewModel(assistedFactory = AddressFormViewModel.Factory::class)
internal class AddressFormViewModel
    @AssistedInject
    constructor(
        /** El uuid de la dirección que se edita; nulo = alta. */
        @Assisted editingAddressId: String?,
        private val addresses: AddressRepository,
        private val catalog: CatalogRepository,
        private val sessionStore: SessionStore,
        private val configService: ConfigService,
        private val locations: LocationSource,
        private val streets: StreetSuggester,
    ) : ViewModel() {
        @AssistedFactory
        interface Factory {
            fun create(editingAddressId: String?): AddressFormViewModel
        }

        private val editingId: UUID? =
            editingAddressId?.let { runCatching { UUID.fromString(it) }.getOrNull() }
        private val _state =
            MutableStateFlow(
                AddressFormState(editingId = editingId, locate = LocateState(available = locations.isAvailable())),
            )
        val state: StateFlow<AddressFormState> = _state.asStateFlow()

        private var job: Job? = null
        private var locateJob: Job? = null
        private var suggestJob: Job? = null

        /** El punto para el que llegó la calle sugerida que hay en el campo: si el punto confirmado cambia, esa calle ya no vale. */
        private var suggestedFor: GeoPoint? = null

        /** El punto y su precisión al abrir el mapa desde «Cambiar»: si la persona vuelve con Atrás, se restauran. */
        private var changeSnapshot: PointSnapshot? = null

        /**
         * El formulario está a la vista (la app en primer plano). Fuera de ella no se empieza ni se aplica ninguna
         * lectura del GPS: la ubicación solo se pide con la persona mirando el formulario (CAX-001).
         */
        private var foreground = true

        /** La cuenta con la que se abrió la pantalla: cada llamada va atada a ella y, sin cuenta, no se llama. */
        private val accountId: String? = (sessionStore.state.value as? SessionState.SignedIn)?.userId

        private val loggedOut get() = _state.value.outcome == FormOutcome.LoggedOut

        // Irreversible: la hoja del checkout se cerró con el formulario libre; desde ahí no se guarda ni se borra.
        private var released = false

        /** El punto con el que se abrió: solo si cambia (o no estaba confirmado) viaja al guardar. */
        private var originalPoint: GeoPoint? = null
        private var originalConfirmed = false

        init {
            val watch = SessionWatch()
            viewModelScope.launch {
                sessionStore.state.collect {
                    if (watch.ended(it)) {
                        job?.cancel()
                        locateJob?.cancel()
                        suggestJob?.cancel()
                        _state.update { s -> s.copy(outcome = FormOutcome.LoggedOut) }
                    }
                }
            }
            load()
        }

        /** Carga (o reintenta cargar) el formulario. Con la hoja del checkout ya cerrada no llama (CAX-005). */
        fun load() {
            if (released || job?.isActive == true || loggedOut) return
            val account = accountId ?: return endSession()
            _state.update { it.copy(loading = true, loadError = null) }
            job = viewModelScope.launch { loadAll(account) }
        }

        fun onLabel(value: String) = edit { it.copy(label = value) }

        fun onLine(value: String) {
            // Lo que la persona escribe gana: la búsqueda de la calle deja de importar.
            suggestJob?.cancel()
            edit {
                it.copy(
                    line = value.take(ADDRESS_LINE_MAX),
                    lineSuggested = false,
                    localityOnly = null,
                    suggesting = false,
                )
            }
        }

        fun onReference(value: String) = edit { it.copy(reference = value.take(ADDRESS_REFERENCE_MAX)) }

        fun onMakeDefault(value: Boolean) = edit { it.copy(makeDefault = value) }

        /**
         * El mapa dejó de moverse por un gesto de la persona: ese es el punto que eligió. Manda sobre el GPS: una lectura
         * que aún estaba en curso se cancela y no lo pisa.
         */
        fun onPointChosen(point: GeoPoint) {
            if (_state.value.busy) return
            stopLocating()
            // Un punto marcado a mano ya no es la lectura del GPS: su precisión deja de valer.
            edit { it.copy(point = point, accuracyM = null, locate = it.locate.copy(notice = null, located = null)) }
        }

        /** La persona toca «Cambiar» en los datos: se guarda el punto de ahora por si vuelve con Atrás. */
        fun beginChange() {
            val s = _state.value
            changeSnapshot = PointSnapshot(s.point, s.accuracyM)
        }

        /** Atrás en el mapa venido de «Cambiar»: vuelve el punto de antes, con lo escrito intacto. */
        fun cancelChange() {
            val snapshot = changeSnapshot ?: return
            changeSnapshot = null
            stopLocating()
            edit {
                it.copy(point = snapshot.point, accuracyM = snapshot.accuracyM, locate = it.locate.copy(located = null))
            }
        }

        /**
         * «Sí, aquí es mi puerta»: el punto queda confirmado y se le pide la calle al geocodificador del sistema. Solo
         * rellena el campo si está vacío o si lo que hay es una sugerencia anterior que la persona no tocó: lo que escribió
         * ella no se pisa (CUS-ADR-016, CUS-ADR-017).
         */
        fun onPointConfirmed() {
            changeSnapshot = null
            val s = _state.value
            val point = s.point ?: return
            if (s.busy || (s.line.isNotBlank() && !s.lineSuggested)) return
            suggestJob?.cancel()
            // La calle sugerida para otro punto, que la persona no tocó, ya no vale: se descarta antes de buscar la nueva.
            val stale = s.lineSuggested && suggestedFor != point
            _state.update {
                if (stale) {
                    it.copy(suggesting = true, localityOnly = null, line = "", lineSuggested = false)
                } else {
                    it.copy(suggesting = true, localityOnly = null)
                }
            }
            suggestJob =
                viewModelScope.launch {
                    // Tope propio: si el geocodificador no contesta, la persona sigue escribiendo y guarda.
                    val suggestion =
                        withTimeoutOrNull(GEOCODE_TIMEOUT_MS) { streets.suggest(point) } ?: StreetSuggestion.None
                    settle { it.withSuggestion(suggestion) }
                    if (_state.value.lineSuggested) suggestedFor = point
                }
        }

        /**
         * «Usar mi ubicación», ya resuelto el permiso por la pantalla. Con permiso (preciso o aproximado) se pide UNA
         * lectura; sin él, se dice y la persona sigue a mano. El permiso solo se pide al tocar el botón.
         */
        fun onLocationPermission(result: LocationPermission) {
            val s = _state.value
            if (!foreground || loggedOut || s.busy || !s.locate.available) return
            when (result) {
                LocationPermission.Granted -> locate()
                LocationPermission.Denied -> showLocateNotice(LocateNotice.Denied)
                LocationPermission.DeniedForever -> showLocateNotice(LocateNotice.DeniedForever)
            }
        }

        /** La persona salió del formulario (o cerró la hoja): la lectura en curso se cancela. */
        fun stopLocating() {
            locateJob?.cancel()
            locateJob = null
            _state.update { if (it.locate.locating) it.copy(locate = it.locate.copy(locating = false)) else it }
        }

        /**
         * La app pasó a segundo plano ([visible] = `false`: Inicio, pantalla bloqueada, otra app encima) o volvió
         * ([visible] = `true`). Al salir, la lectura en curso se cancela aunque el formulario siga compuesto y este
         * ViewModel vivo; al volver no se pide nada: hace falta un toque nuevo en «Usar mi ubicación» (CAX-001).
         */
        fun onForegroundChanged(visible: Boolean) {
            foreground = visible
            if (!visible) stopLocating()
        }

        private fun locate() {
            if (locateJob?.isActive == true) return
            _state.update { it.copy(locate = it.locate.copy(locating = true, notice = null)) }
            locateJob =
                viewModelScope.launch {
                    // Si el GPS no contesta ni con su propio plazo, se deja de esperar: la persona sigue a mano.
                    val reading = withTimeoutOrNull(LOCATE_GIVE_UP_MS) { locations.current() } ?: LocationReading.NoFix
                    // Una lectura que llega a la vez que la app sale a segundo plano (o ya cancelada) no se aplica.
                    if (!foreground || !isActive) return@launch
                    settle { it.withReading(reading) }
                }
        }

        private fun showLocateNotice(notice: LocateNotice) =
            _state.update { it.copy(locate = it.locate.copy(notice = notice)) }

        fun askDelete() = edit { if (it.editingId != null) it.copy(confirmingDelete = true) else it }

        fun cancelDelete() = edit { it.copy(confirmingDelete = false) }

        private fun edit(change: (AddressFormState) -> AddressFormState) {
            _state.update { if (it.busy) it else change(it).copy(saveError = null) }
        }

        /** Guarda. Con un guardado en curso, o con algo por completar, no hace nada: un doble toque manda una sola vez. */
        fun save() {
            if (released) return
            val s = _state.value
            val point = s.point
            if (!s.canSave || point == null || job?.isActive == true || loggedOut) return
            val account = accountId ?: return endSession()
            // Lo que se guarda es el punto de ahora: una lectura del GPS que llegue después no lo cambia.
            stopLocating()
            suggestJob?.cancel()
            _state.update { it.copy(saving = true, saveError = null, suggesting = false) }
            job =
                viewModelScope.launch {
                    val result =
                        if (editingId == null) create(s, point, account) else update(editingId, s, point, account)
                    when (result) {
                        is ApiResult.Success -> {
                            val saved = FormOutcome.Saved(result.data.id.toString())
                            settle { it.copy(saving = false, outcome = saved) }
                        }

                        is ApiResult.Failure -> {
                            onActionFailure(result.error, account)
                        }
                    }
                }
        }

        /** Borra la dirección que se está editando, ya confirmado en la propia pantalla. */
        fun confirmDelete() {
            val id = editingId ?: return
            if (released) return
            if (!_state.value.confirmingDelete || job?.isActive == true || loggedOut) return
            val account = accountId ?: return endSession()
            _state.update { it.copy(deleting = true, saveError = null) }
            job =
                viewModelScope.launch {
                    when (val result = addresses.delete(id, account)) {
                        is ApiResult.Success -> {
                            settle { it.copy(deleting = false, outcome = FormOutcome.Deleted) }
                        }

                        // Si ya no existe (la borraron en otro teléfono) el resultado es el que se quería.
                        is ApiResult.Failure -> {
                            if (result.error.isNotFound()) {
                                settle { it.copy(deleting = false, outcome = FormOutcome.Deleted) }
                            } else {
                                onActionFailure(result.error, account)
                            }
                        }
                    }
                }
        }

        /**
         * La hoja del checkout pide cerrarse (ya escondida, o con su «Cancelar»): se cierra solo si no hay un guardado
         * ni un borrado en curso, leído ahora en el estado y no en la última recomposición de la hoja. Si se cierra,
         * esta apertura ya no empieza ninguna llamada: un toque que llegue tarde no manda nada cuyo resultado ya no
         * llegaría al checkout. Y si un guardado o un borrado ya terminó sin que nadie lo entregara, va en
         * [SheetClose.Close.pending], para que la hoja lo entregue antes de retirarse (CAX-005).
         */
        fun closeIfIdle(): SheetClose<FormOutcome> {
            if (_state.value.busy) return SheetClose.Busy
            released = true
            return SheetClose.Close(takeResult())
        }

        /**
         * El guardado ([FormOutcome.Saved]) o el borrado ([FormOutcome.Deleted]) terminado, una sola vez: lo recibe
         * quien lo pida primero (el efecto de la hoja o su cierre) y queda marcado como entregado en el mismo cambio de
         * estado. Cualquier otro caso devuelve `null`. Si entrega algo, esta apertura ya no empieza ninguna llamada, como
         * tras [closeIfIdle]: un toque tardío en «Guardar» o en «Borrar», o un reintento de la carga, no sale a la red
         * aunque la hoja aún no se haya retirado (CAX-005).
         */
        fun takeResult(): FormOutcome? {
            var taken: FormOutcome? = null
            _state.update {
                val outcome = it.outcome
                taken = outcome.takeIf { o -> !it.delivered && (o is FormOutcome.Saved || o == FormOutcome.Deleted) }
                if (taken == null) it else it.copy(delivered = true)
            }
            if (taken != null) released = true
            return taken
        }

        private suspend fun create(
            s: AddressFormState,
            point: GeoPoint,
            account: String,
        ): ApiResult<ListCustomerAddresses200ResponseDataItemsInner> =
            addresses.create(
                CreateCustomerAddressRequest(
                    reference = s.reference.trim(),
                    label = s.label,
                    line = s.line.trim(),
                    coordinates =
                        CreateOrderRequestCoordinates(
                            point.lat.toWireCoordinate(),
                            point.lng.toWireCoordinate(),
                        ),
                    accuracyM = s.accuracyM.toWireAccuracy(),
                    // Solo si la persona lo prendió: sin `isDefault` decide el servidor (la primera queda predeterminada).
                    isDefault = if (s.makeDefault) true else null,
                ),
                account,
            )

        private suspend fun update(
            id: UUID,
            s: AddressFormState,
            point: GeoPoint,
            account: String,
        ): ApiResult<ListCustomerAddresses200ResponseDataItemsInner> {
            val lat = point.lat.toWireCoordinate()
            val lng = point.lng.toWireCoordinate()
            val before = originalPoint
            val moved =
                !originalConfirmed || before == null || before.lat.toWireCoordinate() != lat ||
                    before.lng.toWireCoordinate() != lng
            return addresses.update(
                id,
                UpdateCustomerAddressRequest(
                    label = s.label,
                    line = s.line.trim(),
                    reference = s.reference.trim(),
                    // El sello del punto lo mueve el punto: si no cambió, no se manda y el servidor conserva el suyo.
                    coordinates = if (moved) UpdateCustomerAddressRequestCoordinates(lat, lng) else null,
                    accuracyM = if (moved) s.accuracyM.toWireAccuracy() else null,
                    isDefault = if (s.makeDefault) true else null,
                ),
                account,
            )
        }

        private suspend fun loadAll(account: String) {
            // Sin la zona de la configuración se usa la de respaldo (la misma que la web).
            val config = (catalog.publicConfig() as? ApiResult.Success)?.data
            val area = CoverageArea.from(config)
            // El umbral de precisión viene de `app_settings` (CUS-ADR-006); sin configuración, 30 m.
            val maxAccuracyM = config?.locationValidation?.maxAccuracyM?.toFloat() ?: DEFAULT_MAX_ACCURACY_M
            when (val result = addresses.list(account)) {
                is ApiResult.Failure -> {
                    onLoadFailure(result.error, account)
                }

                is ApiResult.Success -> {
                    val items = result.data.items.map { it.toUi() }
                    val current = editingId?.let { id -> items.firstOrNull { it.id == id } }
                    if (editingId != null && current == null) {
                        // La borraron en otro teléfono: se muestra como no encontrada.
                        onLoadFailure(AppError.Unknown(code = "not_found", detail = null), account)
                    } else {
                        applyLoaded(area, maxAccuracyM, items.isEmpty(), current)
                    }
                }
            }
        }

        private fun applyLoaded(
            area: CoverageArea,
            maxAccuracyM: Float,
            noAddresses: Boolean,
            current: AddressUi?,
        ) {
            originalPoint = current?.point
            originalConfirmed = current?.confirmed == true
            settle {
                it.copy(
                    loading = false,
                    loadError = null,
                    area = area,
                    maxAccuracyM = maxAccuracyM,
                    hideDefaultSwitch = noAddresses || current?.isDefault == true,
                    label = current?.label?.takeIf { l -> l in ADDRESS_LABELS } ?: it.label,
                    line = current?.line.orEmpty(),
                    reference = current?.reference.orEmpty(),
                    // Un punto sin confirmar no se sella como real: el mapa abre sin pin hasta que la persona lo mueva.
                    point = current?.point?.takeIf { current.confirmed },
                )
            }
        }

        private suspend fun onLoadFailure(
            error: AppError,
            account: String,
        ) {
            if (handleSession(error, account)) return
            settle { it.copy(loading = false, loadError = error) }
        }

        private suspend fun onActionFailure(
            error: AppError,
            account: String,
        ) {
            if (handleSession(error, account)) return
            settle { it.copy(saving = false, deleting = false, confirmingDelete = false, saveError = error) }
        }

        /** Una respuesta que llega después de cerrar la sesión (o de cambiar de cuenta) no deshace el cierre. */
        private fun settle(change: (AddressFormState) -> AddressFormState) {
            _state.update { if (it.outcome == FormOutcome.LoggedOut) it else change(it) }
        }

        /** No hay cuenta con la que hablar con el servidor: el formulario se cierra como si la sesión hubiera terminado. */
        private fun endSession() {
            _state.update { it.copy(saving = false, deleting = false, outcome = FormOutcome.LoggedOut) }
        }

        /**
         * Avisa de un 426 y, ante un 401 de una llamada de [account], cierra la sesión solo si sigue siendo la de esa
         * cuenta: si ya es de otra, esa no se toca. Devuelve `true` si la sesión de esta pantalla terminó.
         */
        private suspend fun handleSession(
            error: AppError,
            account: String,
        ): Boolean {
            configService.reportIfUpgradeRequired(error)
            if (error is AppError.Network && error.cause is AccountMismatchException) {
                // La sesión ya es de otra cuenta: no salió nada. Se cierra sin cerrar la sesión nueva.
                endSession()
                return true
            }
            if (!error.isUnauthorized()) return false
            withContext(NonCancellable) { sessionStore.signOutIf(account) }
            _state.update { it.copy(saving = false, deleting = false, outcome = FormOutcome.LoggedOut) }
            return true
        }
    }
