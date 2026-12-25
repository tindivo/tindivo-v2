package com.tindivo.customer.feature.reviews

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.ReviewRepository
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.error.reportIfUpgradeRequired
import com.tindivo.customer.session.AccountEpoch
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SessionStore
import com.tindivo.customer.support.ReviewPromptStore
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.IOException
import java.time.Clock
import java.util.logging.Level
import java.util.logging.Logger
import javax.inject.Inject
import kotlin.coroutines.cancellation.CancellationException

/**
 * La reseña tras la entrega. Con sesión consulta el pedido pendiente (uno solo); sin sesión no consulta nada. Quien
 * quiera la pregunta emergente (el inicio) llama a [enableAutoPrompt]; quien solo ofrece «Calificar» (el detalle de un
 * pedido) lee [ReviewUiState.pending] y llama a [openForm]. Un fallo al consultar se calla: la reseña nunca estorba.
 */
@HiltViewModel
internal class ReviewViewModel
    @Inject
    constructor(
        private val reviews: ReviewRepository,
        private val sessionStore: SessionStore,
        private val configService: ConfigService,
        private val promptMemory: ReviewPromptMemory,
        private val promptStore: ReviewPromptStore,
        private val clock: Clock,
    ) : ViewModel() {
        private val mutableState = MutableStateFlow(ReviewUiState())
        val state: StateFlow<ReviewUiState> = mutableState.asStateFlow()

        private var autoPrompt = false

        /** Este ViewModel tiene la compuerta ([ReviewPromptMemory]) y aún puede devolverla: la persona no ha hecho nada. */
        private var claimedHere = false
        private var loadedFor: String? = null

        /**
         * Cambia con cada cierre o cambio de cuenta. La carga y el envío anotan la que vieron al empezar y, antes de
         * publicar cualquier resultado (éxito o fallo), comprueban que sigue siendo la misma: si no, lo descartan.
         */
        private val epoch = AccountEpoch(sessionStore)
        private var loadJob: Job? = null
        private var submitJob: Job? = null
        private var promptJob: Job? = null

        init {
            viewModelScope.launch { sessionStore.state.collect { onSession(it) } }
        }

        /** Pide que, si hay un pendiente, salga la pregunta de las cinco estrellas (el inicio). */
        fun enableAutoPrompt() {
            autoPrompt = true
            showPromptIfDue()
        }

        /**
         * El historial lo llama al recargar si ahora hay un pedido activo: la pregunta ya no puede salir y, si estaba
         * abierta sin que la persona hubiera hecho nada, se retira (sin avisar al servidor) y vuelve a poder salir.
         */
        fun disableAutoPrompt() {
            autoPrompt = false
            val current = mutableState.value
            if (current.step != ReviewStep.Prompt) return
            releaseClaim()
            mutableState.value = current.copy(step = ReviewStep.Hidden)
        }

        /** Abre el detalle sin nota puesta (el botón «Calificar» del pedido). */
        fun openForm() {
            consumeClaim()
            mutableState.update {
                if (it.pending == null || it.submitting) {
                    it
                } else {
                    it.copy(step = ReviewStep.Form, error = null, openedByUser = true)
                }
            }
        }

        /** Cambia la nota. Tocar una estrella de la pregunta ya es la respuesta: abre el detalle con la nota puesta. */
        fun onRating(rating: Int) {
            if (rating !in MIN_RATING..MAX_RATING) return
            consumeClaim()
            mutableState.update {
                when {
                    it.submitting -> it
                    it.step == ReviewStep.Prompt -> it.copy(step = ReviewStep.Form, rating = rating, error = null)
                    else -> it.copy(rating = rating)
                }
            }
        }

        fun onTag(id: String) {
            mutableState.update {
                if (it.submitting) it else it.copy(selectedTags = it.selectedTags.toggle(id))
            }
        }

        fun onComment(text: String) {
            mutableState.update { if (it.submitting) it else it.copy(comment = text.take(MAX_REVIEW_COMMENT)) }
        }

        /** Manda la reseña. Un segundo toque mientras envía no hace nada. */
        fun submit() {
            val current = mutableState.value
            val pending = current.pending
            val accountId = loadedFor
            if (pending == null || accountId == null || !current.canSubmit) return
            // `submitting` se fija antes de lanzar nada: un doble toque ve ya el estado nuevo.
            mutableState.update { it.copy(submitting = true, error = null) }
            val started = epoch.generation
            submitJob =
                viewModelScope.launch {
                    val result =
                        reviews.create(
                            accountId = accountId,
                            orderId = pending.orderId,
                            rating = current.rating,
                            tags = pending.tags.map { it.id }.filter { it in current.selectedTags },
                            comment = current.comment.trim().ifEmpty { null },
                        )
                    if (!isCurrent(started, accountId)) return@launch
                    when (result) {
                        is ApiResult.Success -> {
                            // El pedido conserva su nombre para el «¡Gracias!»; `closeThanks` deja todo limpio.
                            mutableState.value =
                                ReviewUiState(pending = pending, step = ReviewStep.Thanks, rating = current.rating)
                            markAnswered(accountId, pending)
                        }

                        is ApiResult.Failure -> {
                            configService.reportIfUpgradeRequired(result.error)
                            val error = ReviewSubmitError(result.error.detail())
                            mutableState.update { it.copy(submitting = false, error = error) }
                        }
                    }
                }
        }

        /** Se terminó el «¡Gracias!» (solo o con «Cerrar»): todo queda como al principio. */
        fun closeThanks() {
            if (mutableState.value.step == ReviewStep.Thanks) mutableState.value = ReviewUiState()
        }

        /**
         * «Ahora no» o cerrar: la hoja se va al instante y el aviso al servidor sale detrás; si falla, se ignora. El
         * pedido se queda como pendiente para que el detalle aún pueda ofrecer «Calificar». Si el detalle se abrió a
         * mano con «Calificar», cerrarlo es solo local: ni avisa al servidor ni anota la marca (el botón no se quema).
         */
        fun dismiss() {
            val current = mutableState.value
            if (current.submitting || current.step == ReviewStep.Hidden) return
            consumeClaim()
            if (current.step == ReviewStep.Thanks) {
                closeThanks()
                return
            }
            val pending = current.pending
            mutableState.update {
                it.copy(
                    step = ReviewStep.Hidden,
                    rating = 0,
                    selectedTags = emptySet(),
                    comment = "",
                    error = null,
                    openedByUser = false,
                )
            }
            val accountId = loadedFor
            if (!current.openedByUser && pending != null && accountId != null) {
                viewModelScope.launch {
                    markAnswered(accountId, pending)
                    reviews.dismiss(accountId, pending.orderId)
                }
            }
        }

        private fun onSession(session: SessionState) {
            when (session) {
                is SessionState.SignedIn -> {
                    if (loadedFor != session.userId) {
                        // De una cuenta a otra sin pasar por la salida: lo de la anterior no se queda ni se publica.
                        clearAccountState()
                        loadedFor = session.userId
                        val started = epoch.generation
                        loadJob = viewModelScope.launch { load(started, session.userId) }
                    }
                }

                SessionState.SignedOut -> {
                    // Lo de la cuenta que salió no se queda en pantalla.
                    loadedFor = null
                    clearAccountState()
                }

                SessionState.Unknown -> {
                    Unit
                }
            }
        }

        /**
         * Sigue siendo la misma cuenta: la generación no cambió Y la sesión vigente, leída ahora, es la de [accountId].
         * La generación sola no basta: solo cambia cuando el colector procesa la sesión, y la continuación de una
         * respuesta ya terminada puede correr antes que el colector.
         */
        private fun isCurrent(
            started: Int,
            accountId: String,
        ) = epoch.isCurrent(started, accountId)

        private fun clearAccountState() {
            epoch.advance()
            loadJob?.cancel()
            loadJob = null
            submitJob?.cancel()
            submitJob = null
            promptJob?.cancel()
            promptJob = null
            releaseClaim()
            mutableState.value = ReviewUiState()
        }

        /** La persona ya respondió a la pregunta: la compuerta se queda reclamada hasta que muera el proceso. */
        private fun consumeClaim() {
            claimedHere = false
        }

        private fun releaseClaim() {
            if (claimedHere) promptMemory.release()
            claimedHere = false
        }

        // Un fallo del disco no debe estorbar: sin marca, lo peor es que la pregunta salga una vez más.
        private suspend fun markAnswered(
            accountId: String,
            pending: PendingReviewUi,
        ) {
            try {
                promptStore.markAnswered(accountId, pending.deliveredAt)
            } catch (e: CancellationException) {
                throw e
            } catch (e: IOException) {
                logger.log(Level.WARNING, "No se pudo anotar la marca de la reseña", e)
            }
        }

        private suspend fun load(
            started: Int,
            accountId: String,
        ) {
            val result = epoch.guarded(started, accountId) { reviews.pending(accountId) } ?: return
            when (result) {
                is ApiResult.Success -> {
                    val pending = result.data?.toUi(clock)
                    mutableState.update { it.copy(pending = pending) }
                    showPromptIfDue()
                }

                is ApiResult.Failure -> {
                    configService.reportIfUpgradeRequired(result.error)
                }
            }
        }

        /**
         * La pregunta sale sola si hay un pendiente reciente (R3), más nuevo que lo ya respondido (R2) y nadie la mostró
         * antes en esta sesión (R1). La compuerta se reclama al final, ya con todo lo demás comprobado.
         *
         * La lectura de la marca es de una cuenta y de un momento: al volver, si la sesión cambió (se cerró, entró
         * otra cuenta o volvió a entrar la misma: A → B → A), no se reclama la compuerta ni se publica nada. Se
         * comprueba con la generación de la cuenta, la de las entradas ([SessionStore.signInGeneration]) y la sesión
         * leída ahora: la continuación puede correr antes de que el colector de la sesión vea el cambio.
         */
        private fun showPromptIfDue() {
            val current = mutableState.value
            val pending = current.pending?.takeIf { autoPrompt && current.step == ReviewStep.Hidden } ?: return
            val accountId = loadedFor ?: return
            if (!isFreshForPrompt(pending.deliveredAt, clock.instant())) return
            val started = epoch.generation
            val signIns = sessionStore.signInGeneration.value
            promptJob?.cancel()
            promptJob =
                viewModelScope.launch {
                    val answered =
                        try {
                            promptStore.lastAnswered(accountId)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: IOException) {
                            logger.log(Level.WARNING, "No se pudo leer la marca de la reseña", e)
                            null
                        }
                    // Primero la generación de las entradas y luego la sesión (ver SessionStore.signInGeneration).
                    if (sessionStore.signInGeneration.value != signIns || !isCurrent(started, accountId)) return@launch
                    if (answered != null && !pending.deliveredAt.isAfter(answered)) return@launch
                    val now = mutableState.value
                    // Mientras se leía la marca algo pudo cambiar: otra cuenta, otro pedido, un cierre o una pregunta
                    // ya abierta.
                    if (!autoPrompt || loadedFor != accountId) return@launch
                    if (now.step != ReviewStep.Hidden || now.pending?.orderId != pending.orderId) return@launch
                    if (!promptMemory.tryClaim()) return@launch
                    claimedHere = true
                    mutableState.value = now.copy(step = ReviewStep.Prompt)
                }
        }
    }

private val logger: Logger = Logger.getLogger("ReviewViewModel")

private fun Set<String>.toggle(id: String): Set<String> = if (id in this) this - id else this + id

/** Solo lo que el servidor explicó con un código del contrato; el detalle de una lectura fallida es técnico. */
private fun AppError.detail(): String? = (this as? AppError.Known)?.detail
