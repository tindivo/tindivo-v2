package com.tindivo.customer.feature.orders

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.generated.model.GetPrepayInfo200ResponseData
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.error.isUnauthorized
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.session.SessionWatch
import com.tindivo.customer.session.isSignedInAs
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.util.UUID
import javax.inject.Inject

/**
 * La sección «Paga tu pedido» del detalle. Pide `prepay-info` cuando la pantalla lo dice ([load]), lleva la cuenta
 * regresiva del plazo de pago que manda el detalle del pedido ([onPaymentWait]) contra el reloj monótono [nanoClock] y
 * envía el comprobante con [ProofSender] (URL firmada → PUT → confirmar). La hora del aparato no interviene: cambiarla
 * no alarga el plazo ni deja enviar después de vencido.
 *
 * La sesión se vigila como en el resto de pantallas de la cuenta ([SessionWatch]): si se cierra o cambia de cuenta, se
 * cancela lo que esté en vuelo, se olvida todo y el ViewModel no vuelve a pedir nada. La sesión del principio es la
 * cuenta Y la generación de entradas con que se adoptó ([SessionStore.signInGeneration]): si alguien entra después,
 * aunque sea la misma cuenta (A → B → A, o cerrar y volver a entrar), también termina (CAX-006). Antes de cada paso y de
 * publicar se comprueba que la sesión vigente sigue siendo esa ([isCurrent]), y cada llamada a la API sale atada a esa
 * cuenta (`boundTo`): nada de una cuenta se confirma ni se muestra en otra.
 *
 * Si al pedir la URL o al confirmar el servidor dice que el pedido ya no espera el pago ([noLongerAwaitsPayment]), la
 * oferta de pago se retira en el acto ([PrepayInfoState.NotAwaiting]: sin destinatario, importe, selector ni envío) y
 * solo vuelve con un `prepay-info` pedido DESPUÉS que diga otra vez `awaiting_payment` (CAX-002).
 *
 * Si se pierde la respuesta al confirmar, la captura queda incierta ([PrepayUiState.proofUncertain], C1D-003): se relee
 * `prepay-info` y no se vuelve a mandar pagar hasta que el servidor diga que la tiene, que la rechazó o que el pedido ya
 * no espera el pago, por esa lectura ([settle]) o por el detalle ([settleByTurn]). En el prepago normal, que siga
 * esperando el pago no prueba que no llegó: la confirmación puede ir todavía en camino. En el prepago normal la duda está
 * también en disco ([ProofDoubts]), anotada antes de confirmar: sobrevive a cerrar la pantalla o la app, y al reabrir se
 * lee antes que `prepay-info` ([recallDoubt]). El pago opcional nunca ordena pagar: su duda vive aquí y la levanta un
 * sondeo posterior a la relectura inmediata, que puede llegar antes que la confirmación (M-1).
 *
 * Una captura que el negocio rechazó no se reenvía sin elegir otra (I-1): el segundo rechazo cancela el pedido. Si el
 * rechazo se ve durante un envío, este se para ([rejectedSince]); si el servidor rechaza un reenvío, se relee antes de
 * ofrecer otro ([PrepayUiState.resendRefused]).
 */
@HiltViewModel
internal class PrepayViewModel
    @Inject
    constructor(
        savedStateHandle: SavedStateHandle,
        private val gateway: PrepayGateway,
        encoder: ProofImageEncoder,
        private val sessionStore: SessionStore,
        private val configService: ConfigService,
        private val nanoClock: MonotonicClock,
        private val pollingDelay: PollingDelay,
        private val doubts: ProofDoubts,
    ) : ViewModel() {
        private val orderId: UUID? = parseOrderId(savedStateHandle.get<String>("id"))
        private val sender = ProofSender(gateway, encoder)
        private val mutableState = MutableStateFlow(PrepayUiState())
        val state: StateFlow<PrepayUiState> = mutableState.asStateFlow()

        private var accountId: String? = null

        /**
         * La [SessionStore.signInGeneration] con la que se adoptó [accountId], leída antes que la sesión. Si la vigente
         * ya es otra, alguien entró desde entonces (otra cuenta o la misma otra vez) y lo de antes no sigue (CAX-006).
         */
        private var accountSignIns: Long? = null
        private var ended = false
        private var wanted = false
        private var generation = 0

        /**
         * El orden de todas las lecturas de `prepay-info`, sea cual sea su vía ([startLoad], [pollOnce], [reread]):
         * [readSeq] sube al PEDIR cada una; [appliedSeq] es la última que se aceptó; [floorSeq] es lo último pedido cuando
         * algo invalidó las que estaban en vuelo (un envío, un `load`, la retirada de la oferta o el fin de la sesión).
         * Una respuesta solo se publica si se pidió después de la última aceptada y después de la última invalidación
         * ([isFresh]): una respuesta vieja nunca pisa a una más nueva, llegue cuando llegue.
         */
        private var readSeq = 0
        private var appliedSeq = 0
        private var floorSeq = 0

        /**
         * El `currentWait` de tipo `payment` del último detalle leído, o el que ya venció y nada levantó todavía
         * ([onPaymentWait]); `null`: sin él no hay cuenta regresiva.
         */
        private var paymentWait: CurrentWait? = null
        private var paymentTurn: PaymentTurn? = null

        /** El `proofAttempt` del último `prepay-info` leído sin una captura incierta: si sube, el servidor recibió otra. */
        private var knownAttempt = 0

        /** Ya se leyó del disco si quedó una duda; desde ahí manda [mutableState]. */
        private var doubtRecalled = false
        private var loadJob: Job? = null
        private var sendJob: Job? = null
        private var countdownJob: Job? = null
        private var pollJob: Job? = null

        init {
            val watch = SessionWatch()
            viewModelScope.launch {
                sessionStore.state.collect { session ->
                    if (watch.ended(session) || enteredSinceAdopted()) {
                        end()
                    } else if (session is SessionState.SignedIn && accountId == null) {
                        adopt(session.userId)
                    }
                }
            }
            // A → B → A, o cerrar y volver a entrar con A, sin que corra el colector de arriba: `StateFlow` le deja ver
            // solo la A final, igual a la de antes, y no emite. La generación de entradas sí cambió, y eso basta.
            viewModelScope.launch {
                sessionStore.signInGeneration.collect { if (!ended && enteredSinceAdopted()) end() }
            }
        }

        /**
         * El plazo que trae el detalle del pedido en cada lectura ([CurrentWait], ya anclado al reloj monótono de antes
         * de la consulta). Solo cuenta uno de tipo `payment`: cualquier otro, o ninguno, quita la cuenta regresiva (no
         * se inventa otra). Uno que llega vencido se ve vencido y no deja enviar.
         *
         * Lo vencido no se deshace con un detalle sin plazo de pago (C1-007): la transferencia se hace fuera de la app y
         * nadie la pararía. Lo levanta un plazo nuevo y vigente, o que el pedido pase a otro [turn].
         */
        fun onPaymentWait(
            wait: CurrentWait?,
            turn: PaymentTurn? = null,
        ) {
            if (ended) return
            val expired = paymentWait?.takeIf { turn == paymentTurn && it.isExpired() }
            settleByTurn(before = paymentTurn, now = turn)
            paymentTurn = turn
            paymentWait = wait?.takeIf { it.kind == WaitKind.Payment } ?: expired
            startCountdown()
        }

        /**
         * El detalle cambió de turno con una captura incierta: el servidor ya dijo qué pasó con ella. Mientras se reenvía
         * no se toca: al terminar se atiende ([catchUpWithTurn]). El pago opcional no pasa por `awaiting_payment`: lo
         * resuelve su sondeo. Fuera de `awaiting_payment` se retira también la que dejó en disco una pantalla anterior,
         * que aquí puede no haberse leído: ya no se pide `prepay-info`.
         */
        private fun settleByTurn(
            before: PaymentTurn?,
            now: PaymentTurn?,
        ) {
            val state = mutableState.value
            if (state.send is SendState.Sending || now == null || now == before) return
            if (now.status != AWAITING_PAYMENT) forgetDoubt()
            if (!state.proofUncertain || before?.status != AWAITING_PAYMENT) return
            when {
                now.isProofInReview -> proofReceived(refresh = false)
                now.status == AWAITING_PAYMENT -> startOver()
                else -> mutableState.update { it.withoutDoubt() }
            }
        }

        /** Desde [before] el negocio rechazó una captura: el pedido vuelve a esperar el pago con un intento más. */
        private fun rejectedSince(before: PaymentTurn?): Boolean {
            val now = paymentTurn ?: return false
            return before != null && now.status == AWAITING_PAYMENT && now.proofAttempts > before.proofAttempts
        }

        /**
         * Atiende el turno que llegó durante un envío que empezó en [before]: ni [settleByTurn] ni [load] hicieron nada
         * entonces, y la pantalla no lo vuelve a decir (I-1).
         */
        private fun catchUpWithTurn(before: PaymentTurn?) {
            settleByTurn(before = before, now = paymentTurn)
            if (rejectedSince(before)) load()
        }

        /**
         * Lee del disco, una sola vez, si una pantalla anterior dejó una captura incierta. `false`: no se pudo leer, así
         * que no se sabe si se puede mandar pagar.
         */
        private suspend fun recallDoubt(
            account: String,
            id: UUID,
        ): Boolean {
            if (doubtRecalled) return true
            val doubt =
                try {
                    doubts.find(account, id)
                } catch (ignored: IOException) {
                    return false
                }
            doubtRecalled = true
            if (doubt != null) {
                knownAttempt = doubt.attempt
                mutableState.update { it.copy(proofUncertain = true) }
            }
            return true
        }

        /** La anota antes de confirmar. Si el disco falla se envía igual: mientras la pantalla viva, basta la memoria. */
        private suspend fun rememberDoubt(
            account: String,
            id: UUID,
        ) {
            val signIns = accountSignIns
            try {
                doubts.remember(ProofDoubt(account, id.toString(), knownAttempt)) {
                    sessionStore.signInGeneration.value == signIns && sessionStore.isSignedInAs(account)
                }
            } catch (ignored: IOException) {
                Unit
            }
        }

        /**
         * El servidor ya dijo qué pasó: tampoco queda en disco, aunque la pantalla se cierre ahora. Si el disco falla, se
         * lee al reabrir y la resuelve el mismo servidor.
         */
        private fun forgetDoubt(account: String? = accountId) {
            val id = orderId
            if (account == null || id == null) return
            viewModelScope.launch {
                withContext(NonCancellable) {
                    try {
                        doubts.forget(account, id)
                    } catch (ignored: IOException) {
                        Unit
                    }
                }
            }
        }

        /** El servidor tiene la captura: es lo mismo que un envío que terminó bien. */
        private fun proofReceived(refresh: Boolean) {
            forgetDoubt()
            sender.forget()
            mutableState.update {
                it.withoutDoubt().copy(
                    send = SendState.Sent,
                    refreshRequests = if (refresh) it.refreshRequests + 1 else it.refreshRequests,
                )
            }
        }

        /** La captura de antes ya no cuenta (la rechazaron): se vuelve a empezar, sin foto ni avisos. */
        private fun startOver() {
            forgetDoubt()
            sender.forget()
            mutableState.update { it.withoutDoubt().copy(photo = null, send = SendState.Idle) }
        }

        private fun CurrentWait.isExpired(): Boolean = countdownAt(this, nanoClock.nanos()) == PrepayCountdown.Expired

        /**
         * La pantalla volvió a la vista, en STARTED o en RESUMED (C1-002). Si el aparato durmió, la espera de la cuenta
         * no despertó, y el detalle puede no traer un plazo nuevo (la consulta tarda o falla): la cuenta se publica ya,
         * en esta misma llamada, con el reloj monótono de ahora, sin esperar a ningún toque ni a ninguna corrutina, y la
         * siguiente espera se cuenta desde aquí. Así no se invita a pagar con minutos de antes de dormir. Llamarla dos
         * veces seguidas no cambia nada.
         */
        fun onForeground() {
            if (ended) return
            refreshCountdown()
            startCountdown()
        }

        /** El pedido espera el pago: pide (o vuelve a pedir) cómo pagar. Mientras se envía no hace nada. */
        fun load() {
            if (ended || mutableState.value.send is SendState.Sending) return
            wanted = true
            val current = mutableState.value
            if (current.send is SendState.Sent || current.info is PrepayInfoState.NotAwaiting) {
                // Un comprobante enviado que vuelve a esperar pago (lo rechazaron), o una oferta que se retiró: se
                // empieza de cero, sin la foto ni el aviso de antes.
                sender.forget()
                mutableState.update { it.copy(photo = null, send = SendState.Idle) }
            }
            accountId?.let(::startLoad)
        }

        /**
         * La foto elegida en el selector; `null` es que se cerró sin elegir. Mientras se envía o ya enviado no cambia
         * nada: un comprobante enviado no se reemplaza; solo se sube otro si el pedido vuelve a esperar pago ([load]).
         */
        fun onPhotoPicked(photo: String?) {
            val send = mutableState.value.send
            val locked = send is SendState.Sending || send is SendState.Sent
            if (photo == null || ended || locked) return
            sender.forget()
            mutableState.update { it.copy(photo = photo, send = SendState.Idle) }
        }

        /** Envía el comprobante. Un toque mientras envía, o ya enviado, no hace nada ([PrepayUiState.canSend]). */
        fun send() {
            // La cuenta publicada puede ir atrasada (el aparato durmió y la espera no despertó): se mira ahora.
            refreshCountdown()
            val current = mutableState.value
            val photo = current.photo
            val account = accountId
            val id = orderId
            if (ended || !current.canSend || photo == null || account == null || id == null) return
            val started = generation
            if (!isCurrent(started, account)) return
            // `Sending` se fija antes de lanzar nada: un doble toque ya ve el estado nuevo. Y toda lectura de
            // `prepay-info` en vuelo (la consulta o la relectura) es anterior a este envío: ya no se aplica.
            dropReadsInFlight()
            mutableState.update { it.copy(send = SendState.Sending) }
            val turn = paymentTurn
            val noteDoubt: suspend () -> Unit = { if (!current.isOptional) rememberDoubt(account, id) }
            sendJob =
                viewModelScope.launch {
                    val step =
                        sender.deliver(account, id, photo, noteDoubt) {
                            isCurrent(started, account) && !rejectedSince(turn)
                        }
                    // Contestó que no a esta: solo sigue la duda de una anterior, si la había.
                    val refused = step is SendStep.ApiFailed && step.confirming && !step.mayHaveArrived
                    if (refused && !current.proofUncertain) forgetDoubt(account)
                    if (!isCurrent(started, account)) return@launch
                    // Se paró a mitad: rechazaron la captura de antes, y esta foto puede ser esa misma.
                    if (step == SendStep.Abandoned) startOver() else publish(step, account, started)
                    if (!ended) catchUpWithTurn(before = turn)
                }
        }

        // Primero la generación y luego la sesión (ver SessionStore.signInGeneration). Si la sesión ya no es la que vio
        // el colector, no se adopta: su siguiente valor terminará el ViewModel.
        private fun adopt(account: String) {
            val signIns = sessionStore.signInGeneration.value
            if ((sessionStore.state.value as? SessionState.SignedIn)?.userId != account) return
            accountSignIns = signIns
            accountId = account
            if (wanted) startLoad(account)
        }

        /** Alguien entró (otra cuenta o la misma otra vez) desde que se adoptó la cuenta. */
        private fun enteredSinceAdopted(): Boolean {
            val adopted = accountSignIns ?: return false
            return sessionStore.signInGeneration.value != adopted
        }

        private fun startLoad(account: String) {
            val id = orderId ?: return
            val started = generation
            if (!isCurrent(started, account)) return
            pollJob?.cancel()
            loadJob?.cancel()
            dropReadsInFlight()
            val request = newRead()
            mutableState.update { it.copy(info = PrepayInfoState.Loading) }
            loadJob =
                viewModelScope.launch {
                    val recalled = recallDoubt(account, id)
                    if (!isCurrent(started, account)) return@launch
                    if (!recalled) {
                        mutableState.update { it.copy(info = PrepayInfoState.Failed(DOUBT_UNREADABLE)) }
                        return@launch
                    }
                    val result = gateway.info(account, id)
                    if (!isCurrent(started, account) || !isFresh(request)) return@launch
                    when (result) {
                        is ApiResult.Success -> {
                            appliedSeq = request
                            settle(result.data)
                            // El pago opcional no tiene plazo: la cuenta depende también de qué oferta es.
                            startCountdown()
                            startPolling()
                        }

                        is ApiResult.Failure -> {
                            if (handleSessionErrors(result.error, account)) return@launch
                            mutableState.update { it.copy(info = PrepayInfoState.Failed(result.error)) }
                        }
                    }
                }
        }

        /**
         * Publica un `prepay-info` recién leído. Con una captura incierta del prepago normal, además mira si la resuelve:
         * en revisión, llegó; con un intento más, llegó y la rechazaron; si el pedido ya no espera el pago, no hay nada que
         * reenviar; si ya había rechazado el reenvío y sigue en el mismo intento, no tiene ninguna. Si nada de eso, la duda
         * y la foto se conservan. En el pago opcional, que todavía no se vea la captura tampoco la levanta aquí: esta
         * lectura puede ir pegada al envío (al girar la pantalla) y lo dirá el sondeo (N-2).
         */
        private fun settle(data: GetPrepayInfo200ResponseData) {
            val info = data.toPrepayState()
            val before = mutableState.value
            if (data.proofOptional || !before.proofUncertain) {
                if (before.proofUncertain) forgetDoubt()
                knownAttempt = data.proofAttempt
                val details = (info as? PrepayInfoState.Ready)?.details
                val unseen = details != null && !details.proofInReview && !details.paymentConfirmed
                val stillInDoubt = unseen && !before.resendRefused
                mutableState.update { (if (stillInDoubt) it else it.withoutDoubt()).copy(info = info) }
                return
            }
            mutableState.update { it.copy(info = info) }
            if (data.hasProofInReview()) {
                proofReceived(refresh = true)
            } else if (info is PrepayInfoState.NotAwaiting || data.proofAttempt > knownAttempt) {
                knownAttempt = data.proofAttempt
                startOver()
                mutableState.update { it.copy(refreshRequests = it.refreshRequests + 1) }
            } else if (before.resendRefused) {
                forgetDoubt()
                mutableState.update { it.withoutDoubt() }
            }
        }

        private fun newRead(): Int = ++readSeq

        /** Lo que ya está en vuelo es anterior a lo que viene: no se aplicará. */
        private fun dropReadsInFlight() {
            floorSeq = readSeq
        }

        private fun isFresh(seq: Int): Boolean = seq > appliedSeq && seq > floorSeq

        /**
         * La tarjeta del pago opcional sigue a la vista y vale la pena preguntar: hay oferta (`Ready` opcional) y el pago
         * aún no está confirmado. Haya o no captura enviada: una confirmación del negocio debe llegar siempre (CAX-001).
         */
        private fun shouldPoll(state: PrepayUiState): Boolean {
            val details = (state.info as? PrepayInfoState.Ready)?.details ?: return false
            return details.optional && !details.paymentConfirmed
        }

        /**
         * Mientras la tarjeta del pago opcional esté a la vista y el pedido no haya terminado, vuelve a pedir
         * `prepay-info` cada [ORDER_POLL_MILLIS], en silencio: sin pasar por `Loading` y, si falla, dejando el estado
         * como está. Lo que diga el servidor se publica con [applyPolled]. Se detiene al confirmarse el pago, al
         * terminar el pedido, ante un 401 o ante un 4xx definitivo; va atado a la sesión y al orden de lecturas
         * ([isFresh]) como [startLoad]: un [load] nuevo lo reemplaza.
         *
         * Solo pregunta mientras alguien observa [state] (CAX-003): antes de cada petición espera a que haya un
         * suscriptor. La pantalla usa `collectAsStateWithLifecycle`, que se desuscribe en segundo plano. [PollingDelay]
         * NO lo detiene: su binding productivo es un `delay` simple (`di/PollingModule.kt`), que corre aunque la
         * pantalla no se vea; lo que corta el sondeo es la espera del suscriptor.
         */
        private fun startPolling() {
            if (!shouldPoll(mutableState.value) || pollJob?.isActive == true) return
            val account = accountId ?: return
            val id = orderId ?: return
            val started = generation
            pollJob =
                viewModelScope.launch {
                    while (shouldPoll(mutableState.value)) {
                        pollingDelay.await(ORDER_POLL_MILLIS)
                        mutableState.subscriptionCount.first { it > 0 }
                        if (!pollOnce(started, account, id)) return@launch
                    }
                }
        }

        /**
         * Una vuelta de la consulta. `false` la corta: sesión terminada, un 401, un 4xx definitivo, el pedido terminado
         * o el pago confirmado. Todo lo demás (corte de red, 5xx, 426, respuesta ilegible, una respuesta invalidada por
         * un envío) se descarta y se reintenta en la siguiente vuelta. Mientras se envía no pregunta.
         */
        private suspend fun pollOnce(
            started: Int,
            account: String,
            id: UUID,
        ): Boolean {
            if (!isCurrent(started, account) || !shouldPoll(mutableState.value)) return false
            // Mientras se envía o se relee tras un envío incierto, la relectura es la que pregunta.
            if (mutableState.value.send is SendState.Sending || mutableState.value.reconciling) return true
            val request = newRead()
            val result = gateway.info(account, id)
            if (!isCurrent(started, account)) return false
            // Una respuesta descartada nunca termina la consulta: sigue con la siguiente vuelta.
            if (!isFresh(request)) return true
            return when (result) {
                is ApiResult.Success -> {
                    appliedSeq = request
                    applyPolled(result.data.toPrepayState())
                    // Solo decide cuándo dejar de preguntar, no qué se permite: lo demás lo dice `canUploadProof`.
                    result.data.status !in FINISHED_ORDER
                }

                is ApiResult.Failure -> {
                    !handleSessionErrors(result.error, account) && !result.error.isDefinitiveClientError()
                }
            }
        }

        /**
         * Publica lo que dijo el servidor. Una captura en revisión pasa a «enviada» (o no cambia nada si ya lo está). Si no,
         * la foto elegida y sin enviar ([SendState.Idle] o [SendState.Failed]) se conserva salvo que el pago esté
         * confirmado o la oferta se haya retirado; una captura enviada que ya no está en revisión se olvida. Mientras se
         * envía no se toca nada. Con [tooSoon] (la relectura pegada al envío), que todavía no se vea la captura no levanta
         * la duda: la confirmación puede ir en camino, y lo dirá un sondeo posterior (M-1).
         */
        private fun applyPolled(
            info: PrepayInfoState,
            tooSoon: Boolean = false,
        ) {
            val details = (info as? PrepayInfoState.Ready)?.details
            val send = mutableState.value.send
            if (send is SendState.Sending) return
            if (details != null && details.optional && details.proofInReview) {
                // Una captura en revisión manda: ya hay una enviada (de aquí, de otro envío o de otro dispositivo).
                if (send !is SendState.Sent) {
                    sender.forget()
                    mutableState.update { it.withoutDoubt().copy(info = info, send = SendState.Sent, photo = null) }
                    startCountdown()
                    startPolling()
                }
                return
            }
            val offerGone = details == null || details.paymentConfirmed
            val keepsPhoto = !offerGone && (send is SendState.Idle || send is SendState.Failed)
            if (!keepsPhoto) sender.forget()
            mutableState.update {
                val stillInDoubt = tooSoon && keepsPhoto && !it.resendRefused
                val read = (if (stillInDoubt) it else it.withoutDoubt()).copy(info = info)
                if (keepsPhoto) read else read.copy(photo = null, send = SendState.Idle)
            }
            startCountdown()
        }

        /**
         * El envío terminó sin saber si el servidor registró la captura (corte de red, 5xx…): se vuelve a leer
         * `prepay-info` en silencio. En el pago opcional, si ya la tiene en revisión se pasa a esperar al negocio y se
         * sondea; si no, se publica con [applyPolled] (sin borrar el aviso de fallo ni la foto, para poder reintentar).
         * En el prepago normal decide [settle].
         */
        private suspend fun reconcileAfterUncertainSend(
            account: String,
            started: Int,
        ) {
            val id = orderId ?: return
            val request = newRead()
            mutableState.update { it.copy(reconciling = true) }
            try {
                reread(account, id, started, request)
            } finally {
                if (!ended) mutableState.update { it.copy(reconciling = false) }
            }
        }

        private suspend fun reread(
            account: String,
            id: UUID,
            started: Int,
            request: Int,
        ) {
            val result = gateway.info(account, id)
            if (!isCurrent(started, account) || !isFresh(request)) return
            when (result) {
                is ApiResult.Success -> {
                    appliedSeq = request
                    if (result.data.proofOptional) {
                        applyPolled(result.data.toPrepayState(), tooSoon = true)
                    } else {
                        settle(result.data)
                    }
                    // La consulta sigue viva mientras la tarjeta esté a la vista (si ya corre, no hace nada).
                    startPolling()
                }

                is ApiResult.Failure -> {
                    val signedOut = handleSessionErrors(result.error, account)
                    // Rechazó el reenvío y no se sabe en qué quedó: sin releerlo no se ofrece mandar nada más.
                    if (!signedOut && mutableState.value.resendRefused) {
                        mutableState.update { it.copy(info = PrepayInfoState.Failed(result.error)) }
                    }
                }
            }
        }

        /**
         * Publica los minutos que quedan del plazo de pago y se despierta solo cuando cambia el número; al vencer, para.
         * Sin plazo de pago, sin cuenta regresiva.
         */
        private fun startCountdown() {
            countdownJob?.cancel()
            val wait = countedPaymentWait()
            if (wait == null) {
                mutableState.update { it.copy(countdown = null) }
                return
            }
            countdownJob =
                viewModelScope.launch {
                    while (true) {
                        val now = nanoClock.nanos()
                        val countdown = countdownAt(wait, now)
                        mutableState.update { it.copy(countdown = countdown) }
                        if (countdown == PrepayCountdown.Expired) break
                        delay(millisUntilNextChange(wait, now))
                    }
                }
        }

        /**
         * El plazo de pago que cuenta: ninguno con la oferta del pago opcional, que no tiene plazo (si contara,
         * escondería el selector de la captura sin decir por qué).
         */
        private fun countedPaymentWait(): CurrentWait? {
            val details = (mutableState.value.info as? PrepayInfoState.Ready)?.details
            return paymentWait.takeUnless { details?.optional == true }
        }

        /** Vuelve a mirar el plazo de pago con el reloj monótono de ahora; si venció, la cuenta se detiene. */
        private fun refreshCountdown() {
            val wait = countedPaymentWait() ?: return
            val countdown = countdownAt(wait, nanoClock.nanos())
            if (countdown == PrepayCountdown.Expired) countdownJob?.cancel()
            mutableState.update { it.copy(countdown = countdown) }
        }

        private suspend fun publish(
            step: SendStep,
            account: String,
            started: Int,
        ) {
            when (step) {
                SendStep.Done -> {
                    proofReceived(refresh = true)
                    startPolling()
                }

                is SendStep.Stopped -> {
                    fail(step.problem, refresh = false, withdraw = false)
                }

                is SendStep.ApiFailed -> {
                    val optional = ((mutableState.value.info as? PrepayInfoState.Ready)?.details?.optional) == true
                    // Sin 4xx o con un corte de red no se sabe qué quedó en el servidor. Si fue al confirmar, puede tener
                    // la captura: desde ya no se vuelve a mandar pagar (C1D-003).
                    val unsure = step.mayHaveArrived
                    val maybeReceived = unsure && step.confirming
                    // Con una duda de antes, un «no» definitivo a este envío puede querer decir que la anterior llegó y
                    // la rechazaron: se relee antes de ofrecer nada (I-1), y ya no se dice que no se sabe (M-2).
                    val withdrawn = !optional && step.error.noLongerAwaitsPayment()
                    val refused =
                        mutableState.value.proofUncertain && step.error.isDefinitiveClientError() && !withdrawn
                    mutableState.update {
                        it.copy(proofUncertain = it.proofUncertain || maybeReceived, resendRefused = refused)
                    }
                    failApi(step.error, account, optional)
                    // Se relee, y mientras llega no se ofrece subir de nuevo (CAX-001, R3-4). Con un 409 el pago opcional
                    // también relee; el prepago normal ya retiró la oferta.
                    val reread =
                        maybeReceived || refused || (optional && (unsure || step.error.noLongerAwaitsPayment()))
                    if (reread && !ended) reconcileAfterUncertainSend(account, started)
                }

                SendStep.Abandoned -> {
                    Unit
                }
            }
        }

        private suspend fun failApi(
            error: AppError,
            account: String,
            optional: Boolean,
        ) {
            if (handleSessionErrors(error, account)) return
            val known = (error as? AppError.Known)?.takeIf { it.status in CLIENT_ERRORS }
            val problem =
                when {
                    error is AppError.Network -> SendProblem.Offline
                    known != null -> SendProblem.Rejected(known.fieldMessage ?: known.detail)
                    else -> SendProblem.Generic
                }
            // El servidor dijo que no (ya no espera pago, intentos agotados…): el detalle se vuelve a consultar. En el
            // pago opcional un 409 no retira la oferta a ciegas: se relee `prepay-info` y decide el servidor.
            fail(problem, refresh = known != null, withdraw = !optional && error.noLongerAwaitsPayment())
        }

        /**
         * Publica el fallo. Con [withdraw], además retira la oferta de pago en la misma publicación: se olvida la foto y
         * lo preparado, y se descarta cualquier `prepay-info` en vuelo, que es anterior a ese «ya no espera el pago».
         */
        private fun fail(
            problem: SendProblem,
            refresh: Boolean,
            withdraw: Boolean,
        ) {
            if (withdraw) {
                forgetDoubt()
                loadJob?.cancel()
                dropReadsInFlight()
                countdownJob?.cancel()
                // Si la oferta vuelve ([load]), un plazo que ya venció sigue vencido.
                paymentWait = paymentWait?.takeIf { it.isExpired() }
                sender.forget()
            }
            mutableState.update {
                val offer =
                    if (withdraw) {
                        it.withoutDoubt().copy(
                            info = PrepayInfoState.NotAwaiting,
                            countdown = null,
                            photo = null,
                        )
                    } else {
                        it
                    }
                offer.copy(
                    send = SendState.Failed(problem),
                    refreshRequests = if (refresh) it.refreshRequests + 1 else it.refreshRequests,
                )
            }
        }

        /**
         * El 426 y el 401 siguen el flujo de toda la app. `true` si fue un 401: la sesión de [account] (la que hizo la
         * petición) se cierra y no hay más. El cierre es `signOutIf`: espera el candado del almacén, y si mientras tanto
         * entró otra cuenta, esa no se toca.
         */
        private suspend fun handleSessionErrors(
            error: AppError,
            account: String,
        ): Boolean {
            if (error is AppError.UpgradeRequired) configService.reportUpgradeRequired(error.minVersion)
            if (!error.isUnauthorized()) return false
            end()
            // El cierre cancela esta misma corrutina: que no corte a medias el borrado de la sesión.
            withContext(NonCancellable) { sessionStore.signOutIf(account) }
            return true
        }

        /**
         * Sigue siendo la misma sesión: el ViewModel no terminó desde [started], nadie entró desde que se adoptó la
         * cuenta ([SessionStore.signInGeneration], leída antes que la sesión) Y la sesión vigente, leída ahora, es la de
         * [account]. Se lee aquí y no se espera al colector: la continuación de una respuesta puede correr antes que él,
         * y tras A → B → A el colector de la sesión puede no enterarse nunca (CAX-006). Si ya no es la misma, termina
         * en el acto ([end]): estado vacío, sin foto ni ruta, y nada en vuelo.
         */
        private fun isCurrent(
            started: Int,
            account: String,
        ): Boolean {
            if (ended || started != generation) return false
            val signIns = sessionStore.signInGeneration.value
            val session = sessionStore.state.value
            val same = signIns == accountSignIns && (session as? SessionState.SignedIn)?.userId == account
            if (!same) end()
            return same
        }

        private fun end() {
            ended = true
            generation++
            dropReadsInFlight()
            loadJob?.cancel()
            sendJob?.cancel()
            countdownJob?.cancel()
            pollJob?.cancel()
            sender.forget()
            paymentWait = null
            accountId = null
            mutableState.value = PrepayUiState()
        }

        private companion object {
            val CLIENT_ERRORS = 400..499
            val FINISHED_ORDER = setOf("delivered", "cancelled")

            /** No se pudo leer si quedó una captura incierta: se dice que no cargó y se ofrece reintentar. */
            val DOUBT_UNREADABLE = AppError.Unknown(code = null, detail = null)
        }
    }

/** No contestó un 4xx (se cortó, un 5xx…): si iba a confirmar, el servidor puede haberla registrado. */
private val SendStep.ApiFailed.mayHaveArrived: Boolean
    get() = error !is AppError.Known || error.status !in CLIENT_ERROR_STATUSES

private const val HTTP_CONFLICT = 409
private const val FIRST_CLIENT_ERROR = 400
private const val LAST_CLIENT_ERROR = 499
private const val HTTP_REQUEST_TIMEOUT = 408
private const val HTTP_TOO_MANY_REQUESTS = 429
private val CLIENT_ERROR_STATUSES = FIRST_CLIENT_ERROR..LAST_CLIENT_ERROR

/**
 * Un 4xx que reintentar no arregla. El 408 y el 429 (`rate_limited`) son pasajeros: se reintentan en la siguiente
 * vuelta. El 401 y el 426 se tratan aparte (el 426 no es un [AppError.Known]).
 */
internal fun AppError.isDefinitiveClientError(): Boolean {
    val status =
        when (this) {
            is AppError.Known -> status
            is AppError.Unknown -> status
            else -> null
        }
    return status in CLIENT_ERROR_STATUSES && status != HTTP_REQUEST_TIMEOUT && status != HTTP_TOO_MANY_REQUESTS
}

/**
 * El servidor dice que el pedido ya no espera el comprobante: `invalid_state_transition` (409 en esta API, sea cual sea
 * el estado HTTP con que llegue) o cualquier 409 de estas rutas. Ante la duda se retira la oferta: un `prepay-info` nuevo
 * la devuelve si de verdad sigue esperando el pago.
 */
internal fun AppError.noLongerAwaitsPayment(): Boolean =
    this is AppError.Known && (code == ApiErrorCode.InvalidStateTransition || status == HTTP_CONFLICT)
