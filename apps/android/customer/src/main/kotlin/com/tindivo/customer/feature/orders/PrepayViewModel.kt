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
import com.tindivo.customer.session.sha256Hex
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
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
 * `prepay-info` y no se vuelve a mandar pagar hasta que el servidor diga que la tiene, que la rechazó, que el pago está
 * confirmado o que el pedido terminó, por una lectura ([recordAfter]) o por el detalle ([settleByTurn]). Que retire la
 * oferta no la resuelve: puede volver con el pedido igual que antes. Que todavía no se vea no prueba que no llegó, pasen
 * los sondeos que pasen: la confirmación puede ir en camino. Que rechace un reenvío, tampoco. La duda
 * está también en disco ([ProofDoubts]), anotada antes de confirmar: sobrevive a cerrar la pantalla o la app, y en cada
 * [load] se lee antes que `prepay-info` ([recallDoubt]), porque otra pantalla del mismo pedido pudo anotar algo. Vale igual
 * para el prepago y para el pago opcional.
 *
 * Una respuesta sobre un intento que ya se conocía no aclara nada, venga de donde venga ([knownAttempt]): el detalle puede
 * llegar tarde y hablar todavía de la captura anterior.
 *
 * Que se quiso mandar una captura se anota antes de la primera petición ([noteTry]): quien toca enviar quizá ya transfirió,
 * llegue o no la captura. Un fallo, o un «no» del servidor, no lo borra: se puede reintentar, pero no se enseña a quién pagar
 * ([PrepayUiState.recordUnknown]) hasta que llegue otra captura de aquí, no quede nada que pagar o la persona diga que no pagó.
 *
 * El pedido puede estar abierto en varios aparatos: una captura en revisión o rechazada puede ser de otro. Solo cuenta como la
 * de aquí si el servidor nombra la misma ruta ([ProofDoubts.answer]); si no, lo anotado se queda.
 *
 * Sin constancia en disco no se manda nada ([SendProblem.NotSaved]). Y si el registro no se puede leer ni escribir, o se
 * perdió (C1D-005), no se sabe si hay una duda ([PrepayUiState.recordUnknown]): no se enseña a quién pagar hasta que el
 * servidor lo aclare, se pueda anotar un envío o la persona diga que todavía no pagó ([onNotPaidYet]) y eso quede guardado.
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
        doubts: ProofDoubts,
    ) : ViewModel() {
        private val orderId: UUID? = parseOrderId(savedStateHandle.get<String>("id"))
        private val sender = ProofSender(gateway, encoder)
        private val proofRecord = OrderProofRecord(doubts, savedStateHandle)

        // Hasta leer el registro no se manda pagar (C1D-003).
        private val mutableState = MutableStateFlow(PrepayUiState(recordPending = true))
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

        /**
         * Los intentos que el servidor ya tenía antes de la captura que importa: la incierta, la que está en revisión o, sin
         * ninguna, la que se mande ahora. Si sube, el servidor dijo algo nuevo de ella.
         */
        private var knownAttempt = 0

        /** La última lectura del registro falló: se repite en cuanto se pueda ([refreshRecord]). */
        private var recordUnread = false

        /** Sube al pedirle algo al registro: lo que se pidió antes ya no se aplica, llegue cuando llegue. */
        private var recordSeq = 0

        /** La duda que anotó el envío en curso. */
        private var noted: ProofDoubt? = null
        private var recordJob: Job? = null
        private var recordChanges: Job? = null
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
            refreshRecord()
        }

        /**
         * El detalle cambió de turno con una captura incierta: puede decir qué pasó con ella. Mientras se reenvía
         * no se toca: al terminar se atiende ([catchUpWithTurn]). El pago opcional no pasa por `awaiting_payment`: lo
         * resuelve su sondeo. Con un turno que la resuelve ([PaymentTurn.settledAttempts]) se retira también la que dejó en
         * disco una pantalla anterior, que aquí puede no haberse leído: ya no se pide `prepay-info`.
         *
         * Una captura en revisión se enseña como enviada, sin tocar lo anotado: el detalle no dice de qué aparato es. Rechazada,
         * lo dice `prepay-info`, y hasta que conteste no se enseña a quién pagar ([load]).
         *
         * El detalle y `prepay-info` llegan cada uno por su lado: uno que solo repite un intento ya conocido habla de la
         * captura anterior, no de esta.
         */
        private fun settleByTurn(
            before: PaymentTurn?,
            now: PaymentTurn?,
        ) {
            val state = mutableState.value
            if (state.send is SendState.Sending || now == null || now == before) return
            if (now.isLate(knownAttempt)) return
            val settled = now.settledAttempts
            if (settled != null) settleOnDisk(seen = settled)
            when {
                settled == ALL_ATTEMPTS -> {
                    mutableState.update { it.withoutDoubt() }
                }

                state.send is SendState.Sent -> {
                    if (now.status == AWAITING_PAYMENT) {
                        load()
                        forgetSent()
                    }
                }

                !state.inDoubt || before?.status != AWAITING_PAYMENT -> {
                    Unit
                }

                now.isProofInReview -> {
                    knownAttempt = maxOf(now.proofAttempts, 1) - 1
                    showSent(refresh = false)
                }

                now.status == AWAITING_PAYMENT -> {
                    if (now.proofAttempts > knownAttempt) load()
                }
            }
        }

        /** Desde [before], con [known] intentos ya conocidos, el negocio rechazó otra captura: vuelve a esperar el pago. */
        private fun rejectedSince(
            before: PaymentTurn?,
            known: Int,
        ): Boolean {
            val now = paymentTurn ?: return false
            return before != null &&
                now.status == AWAITING_PAYMENT &&
                now.proofAttempts > maxOf(before.proofAttempts, known)
        }

        /**
         * Atiende el turno que llegó durante un envío que empezó en [before]: ni [settleByTurn] ni [load] hicieron nada
         * entonces, y la pantalla no lo vuelve a decir (I-1).
         */
        private fun catchUpWithTurn(
            before: PaymentTurn?,
            known: Int,
        ) {
            settleByTurn(before = before, now = paymentTurn)
            if (rejectedSince(before, known)) load()
        }

        /**
         * Lee del disco si quedó una captura incierta, de una pantalla anterior o de otra abierta a la vez. Si falla no se sabe
         * si se puede mandar pagar ([PrepayUiState.recordUnknown]); `prepay-info` se pide igual, porque el servidor puede
         * aclararlo.
         */
        private suspend fun recallDoubt(
            started: Int,
            account: String,
            id: UUID,
        ) {
            val asked = ++recordSeq
            val record = proofRecord.open(account, id, whileSignedInAs(account))
            if (isCurrent(started, account) && asked == recordSeq) applyRecord(record)
        }

        /**
         * Publica lo que dijo el registro; `null`: no contestó, y no se olvida lo que ya se sabía. Con una captura en revisión no
         * hay nada que avisar: lo anotado se vuelve a mirar cuando salga de ahí ([noteAnswer]).
         */
        private fun applyRecord(record: ProofRecord?) {
            recordUnread = record == null
            if (record is ProofRecord.InDoubt) knownAttempt = record.doubt.attempt
            mutableState.update {
                val uncertain = if (record == null) it.proofUncertain else record is ProofRecord.InDoubt
                if (it.send is SendState.Sent) {
                    it.copy(recordPending = false)
                } else {
                    it.copy(
                        proofUncertain = uncertain,
                        resendRefused = it.resendRefused && uncertain,
                        recordUnknown = record == null || record == ProofRecord.Lost || record == ProofRecord.Tried,
                        tried = if (record == null) it.tried else record == ProofRecord.Tried,
                        recordBlocked = it.recordBlocked && record == null,
                        recordPending = false,
                    )
                }
            }
        }

        /**
         * Sin esperar a otro [load], al volver a la pantalla y con cada lectura del servidor: si el celular no pudo leer el
         * registro, se intenta otra vez (un tropiezo del disco pasa solo, y lo que quedó sin anotar se guarda); si pudo, se mira
         * si otra pantalla del pedido dejó una captura incierta; también en cuanto lo anota ([watchRecord]). Si el
         * servidor ya había pasado de ese intento, o lo que había lo aclaró otra pantalla, se vuelve a cargar todo: los datos de
         * esta son de antes y no saben qué fue de esa captura.
         */
        private fun refreshRecord() {
            val account = accountId
            val id = orderId
            val state = mutableState.value
            val withdrawn = state.info is PrepayInfoState.NotAwaiting && !state.doubtOutlivesOffer
            val settled = state.recordPending || state.proofUncertain || withdrawn
            val sending = state.send is SendState.Sending || state.send is SendState.Sent
            if (settled || sending || recordJob?.isActive == true || account == null || id == null) return
            val started = generation
            val asked = ++recordSeq
            recordJob =
                viewModelScope.launch {
                    val unread = recordUnread
                    val record =
                        if (unread) {
                            proofRecord.open(account, id, whileSignedInAs(account))
                        } else {
                            proofRecord.look(account, id, whileSignedInAs(account))
                        }
                    if (record == null || !isCurrent(started, account) || asked != recordSeq) return@launch
                    val answered = record is ProofRecord.InDoubt && record.doubt.attempt < knownAttempt
                    val clearedElsewhere =
                        !unread && record == ProofRecord.Clear && mutableState.value.recordUnknown
                    if (clearedElsewhere || answered) load() else applyRecord(record)
                }
        }

        /** Otra pantalla del mismo pedido anotó o aclaró algo: se mira ya, sin esperar a la siguiente lectura del servidor. */
        private fun watchRecord(account: String) {
            val id = orderId ?: return
            recordChanges = viewModelScope.launch { proofRecord.changes(account, id).collect { refreshRecord() } }
        }

        /**
         * «Todavía no pagué»: con el registro perdido o sin leer, o tras una captura que no llegó, la salida de quien nunca
         * transfirió. Tiene que quedar guardado: si el celular sigue sin poder escribir, quien pague ahora no podría mandar su
         * captura, así que se dice que falta espacio y no se enseña a quién pagar. Si en el disco consta una captura incierta,
         * manda ella. La foto que hubiera elegido no es de un pago: se olvida.
         */
        fun onNotPaidYet() {
            val account = accountId
            val id = orderId
            if (ended || !mutableState.value.canSayNotPaid || account == null || id == null) return
            val started = generation
            if (!isCurrent(started, account)) return
            val asked = ++recordSeq
            recordJob =
                viewModelScope.launch {
                    val record = proofRecord.notPaidYet(account, id, whileSignedInAs(account))
                    if (!isCurrent(started, account) || asked != recordSeq) return@launch
                    if (record == ProofRecord.Clear) forgetSent()
                    applyRecord(record)
                    if (record == null) mutableState.update { it.copy(recordBlocked = true) }
                }
        }

        /** Sigue la misma sesión. Se mira DENTRO de la escritura: nada de una cuenta que ya salió se vuelve a anotar. */
        private fun whileSignedInAs(account: String): () -> Boolean {
            val signIns = accountSignIns
            return { sessionStore.signInGeneration.value == signIns && sessionStore.isSignedInAs(account) }
        }

        /**
         * Anota que se quiere mandar una captura, con [known] intentos hechos, antes de la primera petición. Desde ya no se
         * enseña a quién pagar. `false`: no quedó en disco, así que no se manda nada. Se termina de anotar aunque la persona
         * salga de la pantalla en ese momento: ya tocó enviar.
         */
        private suspend fun noteTry(
            started: Int,
            account: String,
            id: UUID,
            known: Int,
        ): Boolean {
            val order = UnsavedOrder(account, "$id", known)
            val record =
                withContext(NonCancellable) { proofRecord.markTried(order, whileSignedInAs(account)) } ?: return false
            // Anotada sí, pero con la pantalla ya cerrada no se manda nada.
            currentCoroutineContext().ensureActive()
            if (!isCurrent(started, account)) return false
            mutableState.update { it.copy(recordUnknown = true, tried = record == ProofRecord.Tried) }
            return true
        }

        /**
         * La anota antes de confirmar [path]. `false`: no quedó constancia en disco, así que no se puede confirmar. La ruta dice
         * qué intento es: si el servidor ya rechazó una captura que aquí seguía incierta, lo que quede en duda es la siguiente.
         */
        private suspend fun noteDoubt(
            account: String,
            id: UUID,
            path: String,
        ): Boolean {
            val attempt = maxOf(knownAttempt, attemptsBefore(path))
            val doubt = ProofDoubt(account, "$id", attempt, print = sha256Hex(path))
            if (!proofRecord.remember(doubt, whileSignedInAs(account))) return false
            noted = doubt
            knownAttempt = doubt.attempt
            recordUnread = false
            return true
        }

        /**
         * La captura del envío no salió, o el servidor contestó que no: ya no está en duda, y se vuelve a lo que quede anotado:
         * que se quiso mandar ([noteTry]), o una duda anterior que esta pantalla no conocía.
         */
        private suspend fun takeBackNote(
            started: Int,
            account: String,
            known: Int,
        ) {
            val doubt = noted ?: return
            val left = withContext(NonCancellable) { proofRecord.withdraw(doubt) }
            if (!isCurrent(started, account)) return
            knownAttempt = known
            applyRecord(left)
        }

        /**
         * El servidor ya dijo qué pasó hasta el intento [seen]: queda resuelto también en disco, aunque la pantalla se cierre
         * ahora.
         */
        private fun settleOnDisk(seen: Int) {
            val account = accountId ?: return
            val id = orderId ?: return
            val current = whileSignedInAs(account)
            proofRecord.unmark(seen)
            viewModelScope.launch {
                withContext(NonCancellable) { proofRecord.settle(account, id, seen, current) }
            }
        }

        /** El servidor tiene una captura en revisión, de aquí o de otro aparato: ni se manda pagar ni se ofrece subir otra. */
        private fun showSent(refresh: Boolean) {
            sender.forget()
            mutableState.update {
                it.withoutDoubt().copy(
                    send = SendState.Sent,
                    refreshRequests = if (refresh) it.refreshRequests + 1 else it.refreshRequests,
                )
            }
        }

        /** La captura de antes ya no cuenta (salió de revisión, la rechazaron o no era de un pago): se empieza sin foto ni aviso. */
        private fun forgetSent() {
            sender.forget()
            mutableState.update { it.copy(photo = null, send = SendState.Idle) }
        }

        private fun CurrentWait.isExpired(): Boolean = countdownAt(this, nanoClock.nanos()) == PrepayCountdown.Expired

        /**
         * La pantalla volvió a la vista, en STARTED o en RESUMED (C1-002). Si el aparato durmió, la espera de la cuenta
         * no despertó, y el detalle puede no traer un plazo nuevo (la consulta tarda o falla): la cuenta se publica ya,
         * en esta misma llamada, con el reloj monótono de ahora, sin esperar a ningún toque ni a ninguna corrutina, y la
         * siguiente espera se cuenta desde aquí. Así no se invita a pagar con minutos de antes de dormir. Si falta a quién
         * pagar, se pregunta ya, sin esperar el intervalo. Llamarla dos veces seguidas no cambia nada.
         */
        fun onForeground() {
            if (ended) return
            refreshCountdown()
            startCountdown()
            refreshRecord()
            if (mutableState.value.holdsTransfer && !askingNow) {
                pollJob?.cancel()
                startPolling(now = true)
            }
        }

        /** El pedido espera el pago: pide (o vuelve a pedir) cómo pagar. Mientras se envía no hace nada. */
        fun load() {
            if (ended || mutableState.value.send is SendState.Sending) return
            wanted = true
            val current = mutableState.value
            // Una oferta que se retiró: se empieza de cero. Un comprobante enviado sigue enviado hasta que una lectura diga que
            // se vuelve a esperar el pago ([settle]): esta puede fallar, o el detalle que la pidió venir atrasado.
            // Y una captura elegida sin enviar en el pago opcional se queda: quizá ya se transfirió.
            val unsent = current.photo != null && !current.inDoubt && paymentTurn?.prepaid == false
            val withdrawn = current.info is PrepayInfoState.NotAwaiting && !unsent
            if (current.send !is SendState.Sent && withdrawn) forgetSent()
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
            // El detalle puede saber antes que `prepay-info` que hubo otro intento: la duda se compara con el mayor.
            if (!current.proofUncertain) knownAttempt = maxOf(knownAttempt, turn?.proofAttempts ?: 0)
            val known = knownAttempt
            // Lo que se le haya pedido antes al registro es anterior a este envío.
            recordSeq++
            noted = null
            sendJob =
                viewModelScope.launch {
                    val step =
                        // La misma ruta otra vez no es otra captura: vale lo que se diga de la que ya consta en duda.
                        if ((current.proofUncertain && sender.resends(photo)) || noteTry(started, account, id, known)) {
                            sender.deliver(account, id, photo, { path -> noteDoubt(account, id, path) }) {
                                isCurrent(started, account) && !rejectedSince(turn, known)
                            }
                        } else {
                            SendStep.Stopped(SendProblem.NotSaved)
                        }
                    // Contestó que no a esta, o no salió: solo sigue la duda de una anterior, si la había.
                    val refused = step is SendStep.ApiFailed && step.confirming && !step.mayHaveArrived
                    if (refused || step == SendStep.Abandoned) takeBackNote(started, account, known)
                    if (!isCurrent(started, account)) return@launch
                    // Se paró a mitad: rechazaron una captura, y esta foto puede ser esa misma. Que se quiso mandar sigue anotado.
                    if (step == SendStep.Abandoned) {
                        knownAttempt = maxOf(knownAttempt, paymentTurn?.proofAttempts ?: known)
                        forgetSent()
                    } else {
                        publish(step, account, started)
                    }
                    if (!ended) catchUpWithTurn(before = turn, known = known)
                }
        }

        // Primero la generación y luego la sesión (ver SessionStore.signInGeneration). Si la sesión ya no es la que vio
        // el colector, no se adopta: su siguiente valor terminará el ViewModel.
        private fun adopt(account: String) {
            val signIns = sessionStore.signInGeneration.value
            if ((sessionStore.state.value as? SessionState.SignedIn)?.userId != account) return
            accountSignIns = signIns
            accountId = account
            watchRecord(account)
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
            mutableState.update { it.copy(info = PrepayInfoState.Loading, recordPending = true) }
            loadJob =
                viewModelScope.launch {
                    recallDoubt(started, account, id)
                    if (!isCurrent(started, account)) return@launch
                    val result = gateway.info(account, id)
                    if (!isCurrent(started, account) || !isFresh(request)) return@launch
                    when (result) {
                        is ApiResult.Success -> {
                            val record = recordAfter(account, id, result.data)
                            if (!isCurrent(started, account) || !isFresh(request)) return@launch
                            appliedSeq = request
                            settle(result.data, record)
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
         * Lo que queda anotado del pedido con lo que dice el servidor, guardado antes de publicar nada: si se publicara antes, se
         * vería cómo pagar mientras el disco contesta. `null`: el celular no contestó.
         */
        private suspend fun recordAfter(
            account: String,
            id: UUID,
            data: GetPrepayInfo200ResponseData,
        ): ProofRecord? {
            if (data.closesDoubts) {
                settleOnDisk(ALL_ATTEMPTS)
                return ProofRecord.Clear
            }
            // Si antes no se pudo leer o escribir, primero tiene que poderse ([ProofDoubts.open]).
            val blind = recordUnread && proofRecord.open(account, id, whileSignedInAs(account)) == null
            return if (blind) null else proofRecord.answer(account, id, data.serverProof())
        }

        /**
         * Publica un `prepay-info` recién leído. Una captura que siga en duda, o que no llegó, conserva su foto, salvo que haya un
         * rechazo nuevo ([noteAnswer]). Si ya no queda nada que pagar, no.
         */
        private fun settle(
            data: GetPrepayInfo200ResponseData,
            record: ProofRecord?,
        ) {
            val wasInDoubt = mutableState.value.inDoubt
            val answered = noteAnswer(data, record)
            mutableState.update { it.copy(info = data.toPrepayState()) }
            when {
                data.hasProofInReview() -> {
                    if (wasInDoubt) showSent(refresh = true)
                }

                answered -> {
                    forgetSent()
                    mutableState.update { it.copy(refreshRequests = it.refreshRequests + 1) }
                }

                data.closesDoubts -> {
                    sender.forget()
                    mutableState.update { it.copy(photo = null) }
                }
            }
        }

        /**
         * Pasa a la pantalla lo que esta lectura aclara, que ya está en [record]. `true`: había algo pendiente y la foto ya no
         * cuenta, porque no queda nada que pagar o porque se rechazó otra captura; esa puede ser la misma foto, y un segundo
         * rechazo cancela el pedido (I-1). Una en revisión no se avisa de nada. Que ya no se ofrezca pagar
         * ([PrepayInfoState.NotAwaiting]) no aclara nada: el negocio puede estar un rato sin poder confirmar ingresos y la oferta
         * vuelve después, con la transferencia ya hecha (C1D-003).
         */
        private fun noteAnswer(
            data: GetPrepayInfo200ResponseData,
            record: ProofRecord?,
        ): Boolean {
            val before = mutableState.value
            val inReview = data.hasProofInReview()
            val rejected = (before.proofUncertain || before.tried) && !inReview && data.proofAttempt > knownAttempt
            if (record !is ProofRecord.InDoubt && (record != null || !before.proofUncertain)) {
                knownAttempt = data.attemptsBeforeReview()
            }
            if (inReview) return false
            if (before.send is SendState.Sent) forgetSent()
            if (data.closesDoubts) mutableState.update { it.withoutDoubt() } else applyRecord(record)
            return before.inDoubt && (data.closesDoubts || rejected)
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
         * Si la oferta se retiró con una captura en duda, que no llegó o sin enviar, también: la tarjeta sigue ahí con el aviso,
         * y solo así se sabe en qué quedó (C1D-003). En el prepago eso lo dice el detalle, que se consulta solo; pero el detalle no
         * trae la cuenta, así que mientras falte también se pregunta: el plazo corre y nadie debería cerrar y abrir el pedido.
         */
        private fun shouldPoll(state: PrepayUiState): Boolean {
            val details = (state.info as? PrepayInfoState.Ready)?.details
            if (details == null) return state.doubtOutlivesOffer && paymentTurn?.prepaid == false
            return if (details.optional) !details.paymentConfirmed else state.holdsTransfer
        }

        /**
         * Mientras valga la pena ([shouldPoll]), la tarjeta esté a la vista y el pedido no haya terminado, vuelve a pedir
         * `prepay-info` cada [ORDER_POLL_MILLIS], en silencio: sin pasar por `Loading` y, si falla, dejando el estado
         * como está. Lo que diga el servidor se publica con [applyPolled], y en el prepago con [settle], como al abrir. Se
         * detiene al aparecer la cuenta del prepago, al confirmarse el pago, al terminar el pedido, ante un 401 o ante un 4xx
         * definitivo; va atado a la sesión y al orden de lecturas ([isFresh]) como [startLoad]: un [load] nuevo lo reemplaza.
         * Con [now], la primera vuelta no espera el intervalo.
         *
         * Solo pregunta mientras alguien observa [state] (CAX-003): antes de cada petición espera a que haya un
         * suscriptor. La pantalla usa `collectAsStateWithLifecycle`, que se desuscribe en segundo plano. [PollingDelay]
         * NO lo detiene: su binding productivo es un `delay` simple (`di/PollingModule.kt`), que corre aunque la
         * pantalla no se vea; lo que corta el sondeo es la espera del suscriptor.
         */
        private fun startPolling(now: Boolean = false) {
            if (!shouldPoll(mutableState.value) || pollJob?.isActive == true) return
            val account = accountId ?: return
            val id = orderId ?: return
            val started = generation
            pollJob =
                viewModelScope.launch {
                    if (now && !askNow(started, account, id)) return@launch
                    while (shouldPoll(mutableState.value)) {
                        pollingDelay.await(ORDER_POLL_MILLIS)
                        mutableState.subscriptionCount.first { it > 0 }
                        if (!pollOnce(started, account, id)) return@launch
                    }
                }
        }

        /** Hay una vuelta sin espera en curso ([onForeground]): volver a la vista otra vez no la repite. */
        private var askingNow = false

        private suspend fun askNow(
            started: Int,
            account: String,
            id: UUID,
        ): Boolean {
            askingNow = true
            try {
                mutableState.subscriptionCount.first { it > 0 }
                return pollOnce(started, account, id)
            } finally {
                askingNow = false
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
            val mandatory = (mutableState.value.info as? PrepayInfoState.Ready)?.details?.optional == false
            val request = newRead()
            val result = gateway.info(account, id)
            if (!isCurrent(started, account)) return false
            // Una respuesta descartada nunca termina la consulta: sigue con la siguiente vuelta.
            if (!isFresh(request)) return true
            return when (result) {
                is ApiResult.Success -> {
                    val record = recordAfter(account, id, result.data)
                    val applies = isCurrent(started, account) && isFresh(request)
                    if (applies) {
                        appliedSeq = request
                        if (mandatory) settle(result.data, record) else applyPolled(result.data, record)
                        refreshRecord()
                    }
                    // Solo decide cuándo dejar de preguntar, no qué se permite: lo demás lo dice `canUploadProof`.
                    !applies || result.data.status !in FINISHED_ORDER
                }

                is ApiResult.Failure -> {
                    !handleSessionErrors(result.error, account) && !result.error.isDefinitiveClientError()
                }
            }
        }

        /**
         * Publica lo que dijo el servidor. Una captura en revisión pasa a «enviada» (o no cambia nada si ya lo está). Si no,
         * la foto elegida y sin enviar ([SendState.Idle] o [SendState.Failed]) se conserva, también si la oferta se retiró
         * (quizá ya se transfirió), salvo que el pago esté confirmado, el pedido haya terminado, la oferta se haya retirado con
         * una captura en duda o se haya rechazado una; una captura enviada que ya no está en revisión se olvida.
         * Mientras se envía no se toca nada. La duda solo la levanta [recordAfter]: que la captura
         * todavía no se vea, en esta vuelta o en cualquiera, no la levanta (M-1).
         */
        private fun applyPolled(
            data: GetPrepayInfo200ResponseData,
            record: ProofRecord?,
        ) {
            val info = data.toPrepayState()
            val details = (info as? PrepayInfoState.Ready)?.details
            val send = mutableState.value.send
            if (send is SendState.Sending) return
            val answered = noteAnswer(data, record)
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
            val offerGone = data.closesDoubts || (details == null && mutableState.value.inDoubt)
            val keepsPhoto = !offerGone && !answered && (send is SendState.Idle || send is SendState.Failed)
            if (!keepsPhoto) sender.forget()
            mutableState.update {
                val read = it.copy(info = info)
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
                    val record = recordAfter(account, id, result.data)
                    if (!isCurrent(started, account) || !isFresh(request)) return
                    appliedSeq = request
                    if (result.data.proofOptional) {
                        applyPolled(result.data, record)
                    } else {
                        settle(result.data, record)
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
                    settleOnDisk(seen = knownAttempt + 1)
                    showSent(refresh = true)
                    startPolling()
                }

                is SendStep.Stopped -> {
                    if (step.problem == SendProblem.NotSaved) {
                        // Sin constancia en disco tampoco se sabría al reabrir: desde ya no se enseña a quién pagar.
                        applyRecord(null)
                        mutableState.update { it.copy(tried = true) }
                    }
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
         * lo preparado, y se descarta cualquier `prepay-info` en vuelo, que es anterior a ese «ya no espera el pago». No dice
         * qué pasó con una captura de antes: si había una en duda, sigue en duda (C1D-003).
         */
        private fun fail(
            problem: SendProblem,
            refresh: Boolean,
            withdraw: Boolean,
        ) {
            if (withdraw) {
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
                        it.copy(info = PrepayInfoState.NotAwaiting, countdown = null, photo = null)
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
            recordChanges?.cancel()
            sender.forget()
            paymentWait = null
            accountId = null
            mutableState.value = PrepayUiState()
        }

        private companion object {
            val CLIENT_ERRORS = 400..499
            val FINISHED_ORDER = setOf("delivered", "cancelled")
        }
    }

/**
 * No contestó un 4xx (se cortó, un 5xx…), o contestó un 408, que no dice nada de ella: si iba a confirmar, el servidor
 * puede haberla registrado.
 */
private val SendStep.ApiFailed.mayHaveArrived: Boolean
    get() = error !is AppError.Known || error.status !in CLIENT_ERROR_STATUSES || error.status == HTTP_REQUEST_TIMEOUT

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
