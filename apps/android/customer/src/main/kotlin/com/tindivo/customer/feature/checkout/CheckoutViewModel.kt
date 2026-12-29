package com.tindivo.customer.feature.checkout

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.CheckoutRepository
import com.tindivo.core.network.generated.model.CreateOrder201ResponseData
import com.tindivo.core.network.generated.model.CreateOrderRequest
import com.tindivo.core.network.generated.model.CreateOrderRequestGpsValidation
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.feature.PayMethod
import com.tindivo.customer.feature.cart.Cart
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.cart.ReserveResult
import com.tindivo.customer.feature.cart.fingerprint
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.signedInAccount
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.math.BigDecimal
import javax.inject.Inject

/**
 * El checkout «Revisar → Confirmar» (D-49). El servidor manda en todo importe: la app recotiza al cambiar la entrega,
 * la dirección o la bolsa, y otra vez justo antes de crear el pedido; si el total cambió, no crea nada y pide
 * confirmar de nuevo. El pedido sale por [OrderAttemptLedger], que decide si se envía, con qué clave y cuándo hay
 * que pedirle a la persona que revise «Mis pedidos».
 *
 * Un 426 (la app quedó por debajo de la versión mínima) en la carga, la cotización o la creación del pedido se avisa a
 * [ConfigService], como en el resto de la app, y la navegación pasa a la pantalla de actualizar. Un 426 al crear no
 * cambia nada en el libro: el intento conserva su clave como ante cualquier rechazo, así que el reintento tras
 * actualizar consulta antes de enviar y reusa esa clave.
 */
@HiltViewModel
class CheckoutViewModel
    @Inject
    constructor(
        private val loader: CheckoutLoader,
        private val checkout: CheckoutRepository,
        private val cartStore: CartStore,
        private val ledger: OrderAttemptLedger,
        private val sessionStore: SessionStore,
        private val debounce: QuoteDebounce,
        private val configService: ConfigService,
        private val gps: CheckoutGps,
        private val clock: ServerClock,
    ) : ViewModel() {
        private val mutableState = MutableStateFlow(CheckoutUiState())
        val state: StateFlow<CheckoutUiState> = mutableState.asStateFlow()

        private var cart: Cart? = null

        // La cuenta con la que se abrió el sello de [cart] (`null`, un invitado).
        private var cartOpenedFor: String? = null
        private var accountId: String? = null
        private var lastIntent: String? = null
        private var loadedFor: String? = null
        private var lastFingerprint: String? = null

        /** De qué negocio son los datos que se leyeron (o se están leyendo) para el formulario. */
        private var loadedBusiness: String? = null

        /** La huella de la bolsa de la que sale la cotización que se enseña. */
        private var quotedFor: String? = null

        /** Un pedido salió y no consta si llegó: hasta que se sepa, ningún aviso del cambio de bolsa lo tapa. */
        private var unanswered = false

        /** Lo que el formulario dirá al terminar de cargar, aunque la carga falle y se reintente. */
        private var noticeAfterLoad: CheckoutMessage? = null

        /**
         * Cómo se iba a pagar antes de pasar de delivery a recojo (o al revés): el cambio lo suelta a la espera de la
         * cotización nueva, y si con ella queda otro, se avisa.
         */
        private var payBeforeSwitch: PayMethod? = null

        /**
         * La evidencia de ubicación ya leída para un intento. Un reintento del mismo pedido (misma cuenta, misma bolsa,
         * mismo método de pago) reusa la lectura: la clave de idempotencia es la misma y el servidor rechaza esa clave
         * con un cuerpo distinto. Se olvida al cambiar de cuenta y al crearse el pedido.
         */
        private var gpsCapture: GpsCapture? = null

        /** El servidor dijo que es de confianza: la lectura no se adelanta mientras la cotización no lo desmienta. */
        private var prefetchWaitsForQuote = false

        /**
         * Cambia con cada cierre o cambio de cuenta. La carga, las cotizaciones y el envío anotan la que vieron al
         * empezar y, antes de publicar cualquier resultado, comprueban que sigue siendo la misma cuenta: si no, lo
         * descartan.
         */
        @Volatile private var generation = 0
        private var quoteJob: Job? = null
        private var loadJob: Job? = null
        private var addressRefresh: Job? = null
        private var phoneRefresh: Job? = null

        /** Con qué cuenta y en qué generación se abrió la hoja: el resultado de una hoja de otra cuenta no se aplica. */
        private var sheetOwner: String? = null
        private var sheetGeneration = -1

        init {
            viewModelScope.launch { sessionStore.state.collect { onSession(it) } }
            viewModelScope.launch {
                cartStore.cart.collect { sealed ->
                    // El sello se abre aquí, con la cuenta vigente en este momento: una bolsa calculada para otra cuenta no
                    // es la de esta, y se trata como «sin bolsa» hasta que llegue la que sí lo es.
                    val account = sessionStore.state.value.signedInAccount()
                    cartOpenedFor = account
                    onCart(sealed.openFor(account))
                }
            }
        }

        private fun onSession(session: SessionState) {
            when (session) {
                SessionState.Unknown -> {
                    Unit
                }

                SessionState.SignedOut -> {
                    accountId = null
                    clearAccountState(signedOut = true)
                }

                is SessionState.SignedIn -> {
                    val previous = accountId
                    accountId = session.userId
                    // De una cuenta a otra sin pasar por la salida: lo de la anterior no se queda ni se publica.
                    if (previous != null && previous != session.userId) clearAccountState(signedOut = false)
                    // Entró alguien con la bolsa vacía: ya no hay que pedirle que entre.
                    val empty = cart?.isEmpty() != false
                    if (empty && mutableState.value.phase == CheckoutPhase.SignInRequired) {
                        mutableState.update { it.copy(phase = CheckoutPhase.EmptyBag) }
                    }
                    startIfReady()
                }
            }
        }

        /**
         * Sigue siendo la misma cuenta: la generación no cambió Y la sesión vigente, leída ahora, es la de [account].
         * La generación sola no basta: solo cambia cuando el colector procesa la sesión, y la continuación de una
         * respuesta ya terminada puede correr antes que el colector.
         */
        private fun isCurrent(
            started: Int,
            account: String,
        ) = started == generation && (sessionStore.state.value as? SessionState.SignedIn)?.userId == account

        /**
         * Cancela la carga y la cotización (no crean nada) y deja solo las líneas de la bolsa, que son del dispositivo.
         * El envío NO se cancela: si el POST ya salió, el pedido existe y hay que dejar que termine para vaciar la
         * bolsa; su resultado no se publica porque [isCurrent] ya no se cumple.
         */
        private fun clearAccountState(signedOut: Boolean) {
            generation++
            cancelRefreshes()
            quoteJob?.cancel()
            quoteJob = null
            loadJob?.cancel()
            loadJob = null
            lastIntent = null
            payBeforeSwitch = null
            loadedFor = null
            unanswered = false
            totalMoved = false
            noticeAfterLoad = null
            gpsCapture = null
            // La lectura adelantada es de la cuenta que se va: la de la nueva se adelanta al cargar su formulario.
            gps.reset()
            // La bolsa que se abrió para otra cuenta no es de esta: no se carga ni se arranca nada con ella.
            if (cartOpenedFor != sessionStore.state.value.signedInAccount()) cart = null
            val empty = cart?.isEmpty() != false
            mutableState.update {
                CheckoutUiState(
                    phase =
                        when {
                            signedOut -> CheckoutPhase.SignInRequired
                            empty -> CheckoutPhase.EmptyBag
                            else -> CheckoutPhase.Loading
                        },
                    // Solo quedan las líneas de una bolsa abierta para la cuenta vigente (si su entrega llegó antes que
                    // este cierre); si no, las trae la bolsa de la nueva.
                    lines = cart?.takeIf { !it.isEmpty() }?.toBagLines().orEmpty(),
                )
            }
        }

        private fun onCart(current: Cart?) {
            cart = current
            if (current == null || current.isEmpty()) {
                val phase = mutableState.value.phase
                // Sin sesión se sigue pidiendo que entre: que la bolsa quede vacía no lo cambia.
                if (phase != CheckoutPhase.Opening && phase != CheckoutPhase.SignInRequired) {
                    // Sin bolsa no hay nada que cargar ni cotizar: lo que esté en vuelo sería de una bolsa que ya no existe.
                    loadJob?.cancel()
                    loadJob = null
                    quoteJob?.cancel()
                    quoteJob = null
                    cancelRefreshes()
                    // Al enviar, la bolsa se vacía dentro del libro ANTES de abrir el pedido: no debe parpadear.
                    // Sin bolsa tampoco queda hoja abierta: lo que traiga ya no tiene a qué aplicarse.
                    if (!mutableState.value.sending) showEmptyBag()
                }
                return
            }
            mutableState.update { it.copy(lines = current.toBagLines()) }
            val changed = lastFingerprint != null && lastFingerprint != current.fingerprint()
            lastFingerprint = current.fingerprint()
            // Mientras carga no hace falta nada: al terminar, la carga mira la bolsa de ese momento ([load]).
            if (changed && mutableState.value.phase == CheckoutPhase.Form) {
                if (current.businessId == loadedBusiness) requote(debounced = true) else reloadForOtherBusiness()
            }
            startIfReady()
        }

        /** Sin bolsa, la siguiente se carga desde el principio; de un pedido sin respuesta se sigue avisando. */
        private fun showEmptyBag() {
            loadedFor = null
            noticeAfterLoad = CheckoutMessage.StillProcessing.takeIf { unanswered }
            mutableState.update { it.copy(phase = CheckoutPhase.EmptyBag, sheet = null, lines = emptyList()) }
        }

        /**
         * La bolsa pasó a ser de otro negocio: su nombre, su recojo y su tiempo de llegada también se leen de nuevo, y la
         * cotización de antes no se enseña. Mientras se envía, espera a que el envío termine ([settleBag]). El formulario
         * se abre con [notice], salvo que haya un pedido sin respuesta: de ese se sigue avisando.
         */
        private fun reloadForOtherBusiness(notice: CheckoutMessage? = null) {
            if (locked()) return
            quoteJob?.cancel()
            noticeAfterLoad = if (unanswered) CheckoutMessage.StillProcessing else notice
            mutableState.update { it.copy(quote = null, quoteStatus = QuoteStatus.Loading) }
            reload(prefer = null)
        }

        /** El servidor dijo que el total cambió: la siguiente cotización que llegue se enseña con ese aviso (CUS-CHK-030). */
        private var totalMoved = false

        /** Se fue al pedido que bloquea y todavía no se volvió ([onReturn]). */
        private var wentToBlockingOrder = false

        private fun startIfReady() {
            val account = accountId
            val current = cart
            if (account == null || current == null || current.isEmpty() || loadedFor == account) return
            loadedFor = account
            load(current, account)
        }

        /** Vuelve a leer perfil, direcciones y negocio (después de un fallo). */
        fun retryLoad() = reload(prefer = null)

        /** Como [retryLoad]; si la dirección [prefer] llega en la lista, queda elegida. */
        private fun reload(prefer: String?) {
            val current = cart ?: return
            val account = accountId ?: return
            if (current.isEmpty()) return
            load(current, account, prefer)
        }

        /** Abre una hoja encima del checkout. Mientras se envía no se abre ninguna: el formulario no se edita. */
        fun openSheet(sheet: CheckoutSheet) {
            val current = mutableState.value
            val account = accountId
            if (account == null || current.sending || current.phase != sheet.phase) return
            sheetOwner = account
            sheetGeneration = generation
            mutableState.update { it.copy(sheet = sheet) }
        }

        /** «Intentar de nuevo»: se descarta lo leído y se vuelve a confirmar, que lee de nuevo. */
        fun gpsRetry() {
            if (!takeSheet { it is CheckoutSheet.GpsBlock }) return
            gpsCapture = null
            gps.reset()
            // «Es un reintento» viaja como argumento: una parada antes de enviar no lo deja pegado a la hoja siguiente.
            startConfirm(skipGpsSheet = false, afterRetry = true)
        }

        /**
         * «Continuar sin ubicación»: envía el pedido al recibir con lo que haya (sin `gpsValidation` si no hay permiso,
         * `failed` si no hubo señal) y decide el servidor (CA-CHK-10). Vale para un único envío.
         */
        fun gpsContinue() {
            if (takeSheet { it is CheckoutSheet.GpsBlock }) startConfirm(skipGpsSheet = true, afterRetry = false)
        }

        /** «Cambiar a pago por adelantado»: solo cambia el método; la persona vuelve a confirmar. */
        fun gpsPrepay() {
            if (takeSheet { it is CheckoutSheet.GpsBlock }) selectPay(PayMethod.Prepaid)
        }

        /** Atrás, tocar fuera o «Cerrar»: la hoja se va sin aplicar nada. */
        fun closeSheet() = mutableState.update { it.copy(sheet = null) }

        /** Un toque en «Elige tu dirección»: se cierra la hoja y se cotiza con esa. */
        fun pickAddress(id: String) {
            if (takeSheet { it == CheckoutSheet.ChooseAddress }) selectAddress(id)
        }

        /** La hoja guardó la dirección [id]: se releen las direcciones; si era nueva, queda elegida. */
        fun onAddressSaved(id: String) {
            val added = mutableState.value.sheet == CheckoutSheet.AddAddress
            if (takeSheet { it == CheckoutSheet.AddAddress || it is CheckoutSheet.EditAddress }) {
                refreshAddresses(select = id.takeIf { added })
            }
        }

        /** La hoja de corregir borró la dirección: se releen y, si era la elegida, pasa a la predeterminada. */
        fun onAddressDeleted() {
            if (takeSheet { it is CheckoutSheet.EditAddress }) refreshAddresses(select = null)
        }

        /** La hoja verificó el celular: se relee el perfil para que el botón avance. */
        fun onPhoneVerified() {
            if (takeSheet { it == CheckoutSheet.VerifyPhone }) refreshPhone()
        }

        /** La hoja del nombre guardó el nombre del pedido: se aplica y la hoja se cierra (cerrarla sin guardar no cambia nada). */
        fun onNameSaved(text: String) {
            if (takeSheet { it == CheckoutSheet.EditName }) edit { copy(name = text.trim().take(MAX_NAME_LENGTH)) }
        }

        /** La hoja creó el perfil: se carga el checkout, como al volver de «Completa tu perfil». */
        fun onProfileCompleted() {
            if (takeSheet { it == CheckoutSheet.CompleteProfile }) retryLoad()
        }

        /**
         * Cierra la hoja abierta y dice si su resultado se aplica: tiene que ser la [expected], el checkout seguir en la
         * fase en que se abrió y la sesión seguir siendo la cuenta que la abrió (leída ahora, como en [isCurrent]). Si
         * la sesión cambió, la hoja se cierra igual y no se aplica nada a la cuenta nueva.
         */
        private fun takeSheet(expected: (CheckoutSheet) -> Boolean): Boolean {
            val before = mutableState.value
            val open = before.sheet ?: return false
            val owner = sheetOwner
            mutableState.update { it.copy(sheet = null) }
            val sameAccount = owner != null && isCurrent(sheetGeneration, owner)
            return expected(open) && sameAccount && before.phase == open.phase && !before.sending
        }

        /**
         * Relee solo las direcciones (con el token de la cuenta) y recotiza, sin tocar lo demás del formulario. Si no se
         * pudieron leer, recarga todo y la dirección [select] queda elegida si llega.
         */
        private fun refreshAddresses(select: String?) {
            val account = accountId ?: return
            val started = generation
            addressRefresh?.cancel()
            addressRefresh =
                viewModelScope.launch {
                    val fresh = loader.addresses(account)
                    if (!isCurrent(started, account) || locked()) return@launch
                    if (fresh == null) {
                        reload(prefer = select)
                    } else {
                        mutableState.update { it.withAddresses(fresh, select) }
                        if (!mutableState.value.isPickup) requote(debounced = false)
                    }
                }
        }

        /** Relee el perfil (con el token de la cuenta) para el teléfono; si no se pudo, recarga todo. */
        private fun refreshPhone() {
            val account = accountId ?: return
            val started = generation
            phoneRefresh?.cancel()
            phoneRefresh =
                viewModelScope.launch {
                    val profile = loader.profile(account)
                    if (!isCurrent(started, account) || locked()) return@launch
                    if (profile == null) reload(prefer = null) else mutableState.update { it.withPhoneFrom(profile) }
                }
        }

        private fun cancelRefreshes() {
            addressRefresh?.cancel()
            addressRefresh = null
            phoneRefresh?.cancel()
            phoneRefresh = null
        }

        private fun load(
            current: Cart,
            account: String,
            prefer: String? = null,
        ) {
            loadedBusiness = current.businessId
            totalMoved = false
            mutableState.update { it.copy(phase = CheckoutPhase.Loading, sheet = null) }
            val started = generation
            loadJob?.cancel()
            loadJob =
                viewModelScope.launch {
                    // Una bolsa con la que otra cuenta intentó enviar no se le enseña a esta: nunca un formulario sobre ella.
                    if (!isCurrent(started, account)) return@launch
                    val discarded =
                        try {
                            cartStore.discardForeign(account) { isCurrent(started, account) }
                        } catch (ignored: IOException) {
                            null
                        }
                    if (discarded == true) return@launch // el colector de la bolsa pasa a «bolsa vacía»
                    if (discarded == null) {
                        if (isCurrent(started, account)) {
                            mutableState.update { it.copy(phase = CheckoutPhase.LoadFailed) }
                        }
                        return@launch
                    }
                    if (!isCurrent(started, account)) return@launch
                    val outcome = loader.load(account, current.businessId)
                    if (!isCurrent(started, account)) return@launch
                    when (outcome) {
                        is LoadOutcome.Failed -> {
                            reportUpgrade(outcome.error)
                            mutableState.update { it.copy(phase = CheckoutPhase.LoadFailed) }
                        }

                        LoadOutcome.ProfileMissing -> {
                            mutableState.update { it.copy(phase = CheckoutPhase.ProfileRequired) }
                        }

                        is LoadOutcome.Loaded -> {
                            // La bolsa pudo cambiar durante la carga: el formulario se arma con la de ahora, que es la que
                            // se cotiza y se envía, y con los datos de SU negocio (C1C-001).
                            val bag = cart ?: return@launch
                            if (bag.businessId != current.businessId) {
                                load(bag, account, prefer)
                                return@launch
                            }
                            lastIntent = outcome.data.lastIntent
                            val now = clock.instant()
                            mutableState.update {
                                it.withLoaded(outcome.data, bag, now).preferring(prefer).copy(message = noticeAfterLoad)
                            }
                            noticeAfterLoad = null
                            if (mutableState.value.phase == CheckoutPhase.Form) {
                                prefetchLocation(trusted = outcome.data.previousPurchase)
                                requote(debounced = false)
                            }
                        }
                    }
                }
        }

        /**
         * Como la web: la ubicación se lee al abrir el checkout, no al confirmar. A quien el servidor dice que es de
         * confianza no se le adelanta nada (y se suelta lo que hubiera) hasta que la cotización lo desmienta
         * ([prefetchIfNotTrusted]).
         */
        private fun prefetchLocation(trusted: Boolean) {
            prefetchWaitsForQuote = trusted
            if (trusted) forgetLocation() else gps.prefetch(viewModelScope)
        }

        /** Llegó la cotización de un delivery y no confirma que sea de confianza: se adelanta la lectura, como a cualquiera. */
        private fun prefetchIfNotTrusted(quote: QuoteView) {
            if (!prefetchWaitsForQuote || mutableState.value.isPickup || quote.confirmsTrust()) return
            prefetchWaitsForQuote = false
            gps.prefetch(viewModelScope)
        }

        private fun forgetLocation() {
            gpsCapture = null
            gps.reset()
        }

        /** Mientras se envía, lo que se cotizó y se compara es lo que sale: el formulario no se edita. */
        private fun locked() = mutableState.value.sending

        fun setMethod(method: DeliveryChoice) {
            if (locked()) return
            val current = mutableState.value
            val allowed = if (method == DeliveryChoice.Pickup) current.acceptsPickup else current.acceptsDelivery
            if (!allowed || current.method == method) return
            payBeforeSwitch = current.pay ?: payBeforeSwitch
            // La cotización del otro método no vale para este: no se enseña como elegible mientras llega la nueva.
            edit {
                copy(
                    method = method,
                    pay = null,
                    cash = CashChoice.None,
                    quote = null,
                    quoteStatus = QuoteStatus.Loading,
                )
            }
            requote(debounced = true)
        }

        fun selectAddress(id: String) {
            if (locked()) return
            edit { copy(selectedAddressId = id) }
            requote(debounced = true)
        }

        fun setName(text: String) {
            if (!locked()) edit { copy(name = text.take(MAX_NAME_LENGTH)) }
        }

        fun setNote(text: String) {
            if (!locked()) edit { copy(note = text.take(MAX_DRIVER_NOTE_LENGTH)) }
        }

        /** Solo se puede elegir lo que la cotización marca como disponible. */
        fun selectPay(method: PayMethod) {
            if (locked()) return
            val allowed =
                mutableState.value.quote
                    ?.options
                    ?.any { it.method == method && it.available } == true
            if (allowed) edit { copy(pay = method, cash = if (method == PayMethod.Cash) cash else CashChoice.None) }
        }

        fun selectCash(choice: CashChoice) {
            if (!locked()) edit { copy(cash = choice) }
        }

        fun retryQuote() {
            if (!locked()) requote(debounced = false)
        }

        private inline fun edit(change: CheckoutUiState.() -> CheckoutUiState) =
            mutableState.update { it.change().copy(message = null) }

        private fun requote(debounced: Boolean) {
            quoteJob?.cancel()
            val account = accountId ?: return
            mutableState.update { it.copy(quoteStatus = QuoteStatus.Loading) }
            val started = generation
            quoteJob =
                viewModelScope.launch {
                    if (debounced) debounce.await()
                    val bag = cart
                    val outcome = fetchQuote(bag, account)
                    if (!isCurrent(started, account)) return@launch
                    quotedFor = bag?.fingerprint()
                    val switchedFrom = payBeforeSwitch
                    // De un pedido sin respuesta se sigue avisando: saber si llegó importa más que cómo se paga el siguiente.
                    val notice = if (unanswered) CheckoutMessage.StillProcessing else CheckoutMessage.OptionsChanged
                    mutableState.update {
                        it.withQuote(outcome, lastIntent).warningIfPayChanged(it.pay ?: switchedFrom, notice)
                    }
                    if (outcome is QuoteOutcome.Ok) {
                        if (totalMoved) stop(CheckoutMessage.TotalChanged(outcome.view.total))
                        totalMoved = false
                        payBeforeSwitch = null
                        prefetchIfNotTrusted(outcome.view)
                    }
                }
        }

        private suspend fun fetchQuote(
            bag: Cart?,
            account: String,
        ): QuoteOutcome {
            val current = bag ?: return QuoteOutcome.Failed
            val request = buildQuoteRequest(mutableState.value, current) ?: return QuoteOutcome.Invalid
            return when (val result = checkout.quote(request, account)) {
                is ApiResult.Failure -> QuoteOutcome.Failed.also { reportUpgrade(result.error) }
                is ApiResult.Success -> result.data.toQuoteViewOrNull()?.let(QuoteOutcome::Ok) ?: QuoteOutcome.Invalid
            }
        }

        /** El botón fijo. Un segundo toque mientras se envía no hace nada (además del `Busy` del libro). */
        fun confirm() = startConfirm(skipGpsSheet = false, afterRetry = false)

        /**
         * [skipGpsSheet] («Continuar sin ubicación») vale para ESTE envío y no se guarda en el ViewModel: viaja como
         * argumento hasta [place], así que cualquier parada antes de enviar (total o opciones cambiadas, sin conexión,
         * un 422 que se recotiza) la descarta y el siguiente «Confirmar» vuelve a abrir la hoja.
         */
        private fun startConfirm(
            skipGpsSheet: Boolean,
            afterRetry: Boolean,
        ) {
            val current = mutableState.value
            if (current.phase != CheckoutPhase.Form || current.sending || !current.cta.canConfirm) return
            // La cuenta se captura UNA vez aqui y firma el pedido hasta el POST: la sesion no se vuelve a leer.
            val account = accountId
            // La bolsa tambien se captura UNA vez: es la que se cotiza, la que se compara y la que se envia.
            val bag = cart
            val started = generation
            mutableState.update { it.copy(sending = true, message = null) }
            viewModelScope.launch {
                submit(started, account, bag, skipGpsSheet, afterRetry)
                settleBag()
            }
        }

        private suspend fun submit(
            started: Int,
            account: String?,
            bag: Cart?,
            skipGpsSheet: Boolean = false,
            afterRetry: Boolean = false,
        ) {
            if (started == generation) quoteJob?.cancel()
            if (account == null) {
                if (started == generation) stop(CheckoutMessage.Generic)
                return
            }
            val shown = mutableState.value.quote?.total
            val fingerprint = bag?.fingerprint()
            val shownFor = quotedFor
            val outcome = fetchQuote(bag, account)
            if (!isCurrent(started, account)) return
            val bagChanged = cart?.fingerprint() != fingerprint
            val fresh = (outcome as? QuoteOutcome.Ok)?.view
            if (bagChanged || fresh == null) {
                // Si la bolsa cambió mientras se recotizaba, esta cotización es de la anterior y no se enseña: la de la nueva
                // ya va en camino ([onCart]).
                if (bagChanged) {
                    stop(CheckoutMessage.OptionsChanged)
                } else {
                    mutableState.update { it.withQuote(outcome, lastIntent).copy(sending = false) }
                }
                return
            }
            quotedFor = fingerprint
            val before = mutableState.value
            val next = before.withQuote(outcome, lastIntent)
            mutableState.value = next
            val review = next.mustReview(before, shown, fresh.total, sameBag = shownFor == fingerprint)
            if (review == null) {
                // [fresh] trae el mismo total que se enseñó ([shown]): es el que viaja como `expectedTotal`.
                place(started, account, bag, next, fresh, skipGpsSheet, afterRetry)
            } else {
                reviewUnlessEarlier(started, account, bag, review)
            }
        }

        /**
         * Hay que avisar de [review] antes de enviar, pero un envío sin respuesta manda más: si ya creó el pedido de esta bolsa
         * se abre ese, cueste lo que cueste ahora, y si no se sabe se sigue avisando de él, con el total nuevo ya a la vista.
         */
        private suspend fun reviewUnlessEarlier(
            started: Int,
            account: String,
            bag: Cart?,
            review: CheckoutMessage,
        ) {
            val earlier =
                try {
                    // Como al enviar: si el pedido existe, vaciar la bolsa y olvidar el intento no se corta a medias.
                    bag?.let { ledger.openEarlier(account, it) { fp -> cartStore.consume(account, fp) } }
                } catch (ignored: IOException) {
                    EarlierOrder.Unknown
                }
            if (!isCurrent(started, account)) return
            unanswered = earlier == EarlierOrder.Unknown
            when (earlier) {
                is EarlierOrder.Arrived -> opened(earlier.order.id)
                EarlierOrder.Unknown -> stop(CheckoutMessage.StillProcessing)
                EarlierOrder.None, null -> stop(review)
            }
        }

        /**
         * Al terminar un envío, sea cual sea la rama por la que salió: si el formulario sigue ahí pero la bolsa ya se
         * vació (la consumió el libro, o la vació otro lado mientras `sending` frenaba el aviso), pasa a «bolsa vacía»; y
         * si ya es de otro negocio, se leen los datos de ese y se avisa del cambio.
         * Una bolsa vacía es del dispositivo, así que vale aunque la generación haya cambiado. No pisa `Opening` ni
         * `Reconcile`.
         */
        private fun settleBag() {
            val current = mutableState.value
            val bag = cart
            // «Cuenta en pausa» se queda a la vista aunque ya no haya bolsa, pero la siguiente se carga desde el principio.
            if (current.phase == CheckoutPhase.Blocked && bag?.isEmpty() != false) loadedFor = null
            if (current.phase != CheckoutPhase.Form || current.sending) return
            if (bag == null || bag.isEmpty()) {
                showEmptyBag()
            } else if (bag.businessId != loadedBusiness) {
                reloadForOtherBusiness(notice = CheckoutMessage.OptionsChanged)
            }
        }

        /** El aviso de actualizar no es de una cuenta: vale aunque la respuesta llegue tras cambiar de cuenta. */
        private fun reportUpgrade(error: AppError) {
            if (error is AppError.UpgradeRequired) configService.reportUpgradeRequired(error.minVersion)
        }

        private fun stop(message: CheckoutMessage) = mutableState.update { it.copy(sending = false, message = message) }

        /** Abre la hoja de GPS si hace falta (CUS-CHK-009) y dice si la abrió; consume «Pedir sin ubicación» y el reintento. */
        private fun openGpsSheetIfNeeded(
            started: Int,
            account: String,
            form: CheckoutUiState,
            evidence: CreateOrderRequestGpsValidation?,
            skipGpsSheet: Boolean,
            afterRetry: Boolean,
        ): Boolean {
            if (skipGpsSheet || !gpsBlocks(form, evidence)) return false
            sheetOwner = account
            sheetGeneration = started
            val sheet = CheckoutSheet.GpsBlock(noPermission = evidence == null, afterRetry = afterRetry)
            mutableState.update { it.copy(sending = false, sheet = sheet) }
            return true
        }

        private suspend fun place(
            started: Int,
            account: String,
            current: Cart?,
            form: CheckoutUiState,
            quote: QuoteView,
            skipGpsSheet: Boolean,
            afterRetry: Boolean,
        ) {
            // La ubicación es evidencia, nunca un requisito: sin permiso o sin señal el pedido sale igual (CUS-CHK-009).
            val fix = if (current == null) null else evidenceFor(account, current, form)
            // Una lectura que venció mientras se esperaba (la configuración) cuenta como sin señal (CAX-223-001).
            val evidence = fix?.let(::freshOrFailed)
            // Sin ubicación en un pedido a domicilio que se paga al recibir: se abre la hoja y no sale nada.
            val blocked =
                current != null && isCurrent(started, account) &&
                    openGpsSheetIfNeeded(started, account, form, evidence, skipGpsSheet, afterRetry)
            // Si la cuenta cambió mientras se leía la ubicación no se arma ni se envía nada.
            val request =
                if (current == null || blocked || !isCurrent(started, account)) {
                    null
                } else {
                    buildOrderRequest(form, current, quote, withTrustedFallback(form, evidence))
                }
            if (current == null || request == null) {
                if (!blocked && isCurrent(started, account)) stop(CheckoutMessage.Generic)
                return
            }
            val result = reserveAndSend(started, account, current, request, fix?.readAtMs) ?: return
            // El pedido de la cuenta que salió existe y el libro ya consumió su bolsa; esta pantalla (ya de otra
            // cuenta, o de nadie) no navega a él ni muestra nada suyo.
            if (!isCurrent(started, account)) return
            if (result != PlaceResult.Busy) unanswered = result.leavesDoubt()
            when (result) {
                is PlaceResult.Created -> {
                    val real = result.data.total
                    opened(result.data.id.toString(), bornWith = real.takeIf { it.compareTo(quote.total) != 0 })
                }

                is PlaceResult.AlreadyCreated -> {
                    opened(result.order.id)
                }

                is PlaceResult.Failed -> {
                    failed(result)
                }

                PlaceResult.Busy -> {
                    mutableState.update { it.copy(sending = false) }
                }

                PlaceResult.StillProcessing -> {
                    stop(CheckoutMessage.StillProcessing)
                }

                PlaceResult.NeedsReconciliation, PlaceResult.EarlierOrderArrived -> {
                    mutableState.update {
                        it.copy(
                            phase = CheckoutPhase.Reconcile,
                            sending = false,
                            reconcileSeen = false,
                            earlierOrderArrived = result == PlaceResult.EarlierOrderArrived,
                        )
                    }
                }
            }
        }

        private suspend fun evidenceFor(
            account: String,
            bag: Cart,
            form: CheckoutUiState,
        ): CapturedFix {
            val pay = form.pay
            val key = GpsKey(account, bag.fingerprint(), pay)
            // Al cliente de confianza no se le lee aunque haya permiso (CA-CHK-19). El permiso VIGENTE manda sobre
            // cualquier evidencia ya leída (guardada o adelantada): sin él no sale nada.
            val trusted = form.needsLocation() && !form.asksForLocation()
            if (trusted || (pay != PayMethod.Prepaid && !gps.permissionGranted())) {
                forgetLocation()
                return CapturedFix(null, gps.elapsedMs())
            }
            // La captura guardada caduca con la misma regla de la lectura adelantada (ENC-d): 2 minutos.
            gpsCapture
                ?.takeIf { it.key == key && !it.expired(gps.elapsedMs()) }
                ?.let { return CapturedFix(it.evidence, it.takenAt) }
            // Mientras se espera la lectura el botón lo dice («Verificando tu ubicación…»); pagar por adelantado no lee.
            val waits = pay != PayMethod.Prepaid
            if (waits) mutableState.update { it.copy(locating = true) }
            val fix =
                try {
                    gps.captureFix(pay)
                } finally {
                    if (waits) mutableState.update { it.copy(locating = false) }
                }
            // La captura se fecha con la hora de la lectura que devolvió la propia captura, no con la de confirmar.
            gpsCapture = GpsCapture(key, fix.evidence, fix.readAtMs)
            return fix
        }

        /** ¿Ya pasaron [GPS_FIX_MAX_AGE_MS] desde [readAtMs] (en el reloj de [CheckoutGps.elapsedMs])? */
        private fun stale(readAtMs: Long?): Boolean =
            readAtMs != null && gps.elapsedMs() - readAtMs >= GPS_FIX_MAX_AGE_MS

        /**
         * Las coordenadas de una lectura que ya tiene 2 minutos no salen (ENC-d, CAX-223-001): el pedido queda como si el
         * GPS no hubiera contestado (`failed`, sin coordenadas) y decide el servidor; se descartan las cachés para que el
         * siguiente intento lea de nuevo. Lo que no lleva coordenadas (`failed`, `manual_skip_prepaid`, nada) no cambia.
         */
        private fun freshOrFailed(fix: CapturedFix): CreateOrderRequestGpsValidation? {
            val evidence = fix.evidence
            if (evidence?.lat == null || !stale(fix.readAtMs)) return evidence
            gpsCapture = null
            gps.reset()
            return failedEvidence()
        }

        /**
         * Reserva la bolsa y envía el pedido. `null` si no se envió nada y el estado ya quedó puesto: la bolsa era de
         * otra cuenta (se descarta), cambió, o no consta qué pasó con el pedido o con la bolsa (el siguiente intento
         * consulta antes de enviar).
         */
        private suspend fun reserveAndSend(
            started: Int,
            account: String,
            current: Cart,
            request: CreateOrderRequest,
            readAtMs: Long?,
        ): PlaceResult<CreateOrder201ResponseData>? =
            try {
                // Desde que se reserva la bolsa hasta que el libro consume el intento NO se cancela: salir de la
                // pantalla limpia el ViewModel, y si el POST ya salió el pedido existe y la bolsa se vacía igual.
                withContext(NonCancellable) {
                    // La bolsa se consume DENTRO del libro, antes de olvidar el intento.
                    if (reserve(started, account, current) && isCurrent(started, account)) {
                        val consume: suspend (String) -> Unit = { fp -> cartStore.consume(account, fp) }
                        ledger.place(account, current, consume) { key ->
                            checkout.createOrder(withCurrentEvidence(request, readAtMs), key, account).also {
                                if (it is ApiResult.Failure) reportUpgrade(it.error)
                            }
                        }
                    } else {
                        null
                    }
                }
            } catch (ignored: IOException) {
                if (isCurrent(started, account)) {
                    unanswered = true
                    stop(CheckoutMessage.StillProcessing)
                }
                null
            }

        /**
         * EL punto de control de la ubicación: se mira justo antes de cada POST, ya pasadas todas las esperas
         * (configuración, reserva, consulta del libro). Si la lectura ([readAtMs]) ya tiene 2 minutos, sus coordenadas no
         * salen: la petición va con `failed` (CAX-223-001). Si revocaron el permiso, sale sin `gpsValidation`. En los dos
         * casos, con la misma clave y descartando las cachés de ubicación.
         */
        private fun withCurrentEvidence(
            request: CreateOrderRequest,
            readAtMs: Long?,
        ): CreateOrderRequest {
            val evidence = request.gpsValidation ?: return request
            // Pagar por adelantado no lee ubicación: no depende del permiso.
            if (evidence.method == CreateOrderRequestGpsValidation.Method.manual_skip_prepaid) return request
            // `failed` no lleva coordenadas: la falta de ubicación se guarda igual con o sin permiso.
            if (evidence.method == CreateOrderRequestGpsValidation.Method.failed) return request
            // El permiso va primero: «dijo que no» (sin `gpsValidation`) manda sobre «el GPS no contestó» (`failed`).
            val replacement =
                when {
                    !gps.permissionGranted() -> null
                    evidence.lat != null && stale(readAtMs) -> failedEvidence()
                    else -> return request
                }
            gpsCapture = null
            gps.reset()
            return request.copy(gpsValidation = replacement)
        }

        private fun failedEvidence() =
            CreateOrderRequestGpsValidation(method = CreateOrderRequestGpsValidation.Method.failed)

        /** La bolsa con la que otra cuenta intentó enviar no se envía ni se enseña: se descarta. */
        private suspend fun reserve(
            started: Int,
            account: String,
            current: Cart,
        ): Boolean =
            when (cartStore.reserve(account, current.fingerprint()) { isCurrent(started, account) }) {
                ReserveResult.Foreign -> {
                    // La escritura de `reserve` ya vació la bolsa. La fase la resuelven el colector de la bolsa y
                    // `settleBag`, en cualquiera de los dos órdenes.
                    if (isCurrent(started, account)) mutableState.update { it.copy(sending = false) }
                    false
                }

                ReserveResult.Changed -> {
                    if (isCurrent(started, account)) stop(CheckoutMessage.OptionsChanged)
                    false
                }

                ReserveResult.Reserved -> {
                    true
                }
            }

        private fun failed(result: PlaceResult.Failed) {
            mutableState.update { it.withRejection(result.error) }
            // El servidor pide pagar por adelantado: es lo que se propone cuando la cotización nueva lo traiga (la de un
            // cliente que era de confianza no lo traía, y se quedaría sin la opción que el aviso le dice que elija).
            if (result.error.isPrepayRequired()) lastIntent = PayMethod.Prepaid.wire
            // Nunca se reenvía solo: se enseña lo que cuesta ahora y la persona vuelve a confirmar.
            totalMoved = result.error.isTotalChanged()
            val asksForQuote = result.error.needsNewQuote() && mutableState.value.phase == CheckoutPhase.Form
            if (asksForQuote) requote(debounced = false)
        }

        // El pedido existe y el libro ya vació la bolsa (con `sending` aún activo, así que no parpadeó «bolsa vacía»).
        private fun opened(
            orderId: String,
            bornWith: BigDecimal? = null,
        ) {
            gpsCapture = null
            mutableState.update {
                it.copy(
                    phase = CheckoutPhase.Opening,
                    createdOrderId = orderId,
                    bornWithTotal = bornWith,
                    sending = false,
                )
            }
        }

        /** «Ver el pedido #…» del bloqueo por pago (CUS-CHK-019). Sin su `id` en el 409, lo busca una vez por toque. */
        fun findBlockingOrder() {
            val account = accountId
            val shortId = mutableState.value.blockedShortId
            if (account == null || shortId == null || mutableState.value.blockingOrder != null) return
            val known = mutableState.value.blockedOrderId
            if (known != null) {
                mutableState.update { it.copy(blockingOrder = BlockingOrder.Found(known)) }
                return
            }
            val started = generation
            mutableState.update { it.copy(blockingOrder = BlockingOrder.Searching) }
            viewModelScope.launch {
                val found = loader.orderIdOf(account, shortId)
                if (!isCurrent(started, account)) return@launch
                val result = found?.let(BlockingOrder::Found) ?: BlockingOrder.NotFound
                mutableState.update { if (it.blockedShortId == shortId) it.copy(blockingOrder = result) else it }
            }
        }

        /** La pantalla ya fue al pedido (o a «Mis pedidos»). */
        fun blockingOrderHandled() {
            wentToBlockingOrder = true
            mutableState.update { it.copy(blockingOrder = null) }
        }

        /**
         * El checkout vuelve a la vista. Si se había ido a ver el pedido que bloquea, el caso pudo resolverse: se vuelve a
         * leer todo. Ninguna lectura dice si un pago bloquea: si sigue sin resolver, lo dirá otra vez el 409 al confirmar.
         */
        fun onReturn() {
            if (!wentToBlockingOrder) return
            wentToBlockingOrder = false
            if (mutableState.value.blockedShortId != null) retryLoad()
        }

        /** La persona abrió «Mis pedidos» desde la vista de reconciliación. */
        fun ordersOpened() = mutableState.update { it.copy(reconcileSeen = true) }

        /** «Ya revisé, hacer este pedido»: olvida el intento anterior y vuelve a intentar UNA vez. */
        fun acknowledgeAndRetry() {
            val account = accountId
            // La bolsa tambien se captura UNA vez: es la que se cotiza, la que se compara y la que se envia.
            val bag = cart
            val started = generation
            if (account == null || !mutableState.value.canOrderAnother) return
            mutableState.update { it.copy(phase = CheckoutPhase.Form, sending = true, message = null) }
            viewModelScope.launch {
                val forgotten =
                    try {
                        ledger.acknowledgeReconciled(account)
                        true
                    } catch (ignored: IOException) {
                        false
                    }
                if (!forgotten) {
                    // El intento anterior sigue apuntado: no se envía nada, y la persona puede volver a tocar.
                    if (isCurrent(started, account)) {
                        stop(CheckoutMessage.Generic)
                        mutableState.update { it.copy(phase = CheckoutPhase.Reconcile) }
                    }
                    return@launch
                }
                // Ya revisó «Mis pedidos»: del pedido anterior no queda nada que avisar.
                if (started == generation) unanswered = false
                submit(started, account, bag)
                settleBag()
            }
        }
    }

/** Tras este resultado sigue sin saberse si el pedido llegó (corte de red, 5xx, o uno anterior en camino). */
private fun PlaceResult<*>.leavesDoubt(): Boolean =
    this == PlaceResult.StillProcessing ||
        this == PlaceResult.NeedsReconciliation ||
        (this is PlaceResult.Failed && error.toAttemptOutcome() == AttemptOutcome.Unknown)

private data class GpsKey(
    val account: String,
    val fingerprint: String,
    val pay: PayMethod?,
)

private class GpsCapture(
    val key: GpsKey,
    val evidence: CreateOrderRequestGpsValidation?,
    /** El instante de la lectura, en el reloj de [CheckoutGps.elapsedMs]. */
    val takenAt: Long,
) {
    fun expired(nowMs: Long): Boolean = nowMs - takenAt >= GPS_FIX_MAX_AGE_MS

    override fun toString(): String = "GpsCapture(***)"
}
