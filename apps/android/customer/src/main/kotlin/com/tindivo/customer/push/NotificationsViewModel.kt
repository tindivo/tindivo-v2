package com.tindivo.customer.push

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.tindivo.customer.di.DeviceSdkInt
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import javax.inject.Inject

/** El registro visto desde la UI: reintentar, encender y apagar los avisos de este aparato (lo implementa [PushRegistrar]). */
interface PushSwitch {
    fun refresh()

    suspend fun optIn()

    suspend fun optOut()
}

/** Lo que la UI no puede hacer sola: el diálogo del sistema o los ajustes de avisos de la app. */
enum class NotificationsEvent { RequestPermission, OpenSettings }

data class NotificationsUi(
    /** `null` hasta leer lo guardado, y mientras el disco no deje leerlo: no se sabe, así que no se enseña nada. */
    val status: NotificationStatus? = null,
    /** La hoja «¿Activar notificaciones?» sobre el detalle del pedido (CUS-NOT-001). */
    val sheetVisible: Boolean = false,
    /** La hoja se está ofreciendo: ya anotada, a la vista o a punto de salir. */
    val offering: Boolean = false,
) {
    /** La franja del detalle. Mientras se ofrece la hoja, esa es la única pregunta. */
    val banner: BannerExit? get() = status?.banner?.takeUnless { offering }
}

/**
 * Los avisos desde la UI: la hoja del primer pedido vivo que se abre, la franja del detalle y el interruptor de Cuenta. Lo
 * del sistema se vuelve a leer en [onResume] (al volver de Ajustes, CA-NOT-05).
 */
@HiltViewModel
class NotificationsViewModel
    @Inject
    constructor(
        private val prefsStore: NotificationPrefsStore,
        private val access: NotificationAccess,
        private val push: PushSwitch,
        @param:DeviceSdkInt private val sdkInt: Int,
    ) : ViewModel() {
        private val system = MutableStateFlow(readSystem())
        private val offer = MutableStateFlow(Offer.None)

        /** Sube con cada estado del pedido: una decisión de mostrar la hoja tomada con un número anterior ya no vale. */
        private var offerTurn = 0

        /** El último estado del pedido admite la hoja. */
        private var moment = false
        private val events = Channel<NotificationsEvent>(Channel.BUFFERED)

        val event: Flow<NotificationsEvent> = events.receiveAsFlow()

        val state: StateFlow<NotificationsUi> =
            combine(prefsStore.observed(), system, offer) { prefs, sys, now ->
                NotificationsUi(
                    status = prefs?.let { NotificationStatus.of(it, sys) },
                    sheetVisible = now == Offer.Visible,
                    offering = now != Offer.None,
                )
            }.stateIn(viewModelScope, SharingStarted.Eagerly, NotificationsUi())

        fun onResume() {
            system.value = readSystem()
        }

        /**
         * El detalle mostró un pedido con [status] (vacío si ya no hay un pedido que mostrar): si es el momento y nunca
         * se ofreció, sale la hoja (una sola vez). Si el pedido deja de estar vivo (cancelado, entregado o un estado que
         * esta versión no conoce), la hoja se retira sin contar como respuesta, aunque ya se ofreció y no vuelve a salir
         * (CUS-NOT-001, CA-NOT-01), y una decisión pendiente de mostrarla (la lectura de preferencias aún en vuelo) ya no
         * la muestra.
         */
        fun onOrderStatus(status: String) {
            moment = pushOfferMoment(status)
            if (!moment) {
                offerTurn++
                withdraw()
                return
            }
            if (offer.value != Offer.None) return
            val turn = ++offerTurn
            launchTolerant {
                // Lo normal: ya se ofreció, y no hay nada que esperar.
                if (prefsStore.current().offered || turn != offerTurn) return@launchTolerant
                // Dice que no, pero la respuesta puede estar todavía escribiéndose: se mira detrás de esa escritura.
                val prefs = prefsStore.settled()
                // Mientras se leía, el pedido cambió: decide la lectura del estado nuevo, no esta.
                if (turn != offerTurn || prefs.offered) return@launchTolerant
                if (NotificationStatus.of(prefs, system.value).on) {
                    // Ya llegan (Android anterior a 13, o el permiso ya estaba): no se pregunta, pero el momento pasó.
                    prefsStore.remember { it.copy(offered = true) }
                } else {
                    present()
                }
            }
        }

        /**
         * Se ofrece una sola vez aunque después falle todo: primero queda en disco que se ofreció, y solo entonces sale
         * la hoja. Si el disco no deja anotarlo, esta vez no sale (se intenta con el siguiente estado del pedido). No se
         * corta a medias: si la pantalla se cierra mientras se anota, se deshace.
         */
        private suspend fun present() =
            withContext(NonCancellable) {
                offer.value = Offer.Preparing
                try {
                    prefsStore.update { it.copy(offered = true) }
                } catch (ignored: IOException) {
                    offer.value = Offer.None
                    return@withContext
                }
                if (moment) offer.value = Offer.Visible else giveBack()
            }

        // Ya se vio: sigue anotada como ofrecida, aunque nadie respondiera (C3-E-R1-04). Queda el interruptor de Cuenta.
        private fun withdraw() {
            if (offer.value == Offer.Visible) offer.value = Offer.None
        }

        // Se anotó, pero el pedido dejó de estar vivo (o la pantalla se cerró) antes de enseñarla: no cuenta.
        private fun giveBack() {
            prefsStore.remember { it.copy(offered = false) }
            offer.value = Offer.None
        }

        // La pantalla se cierra con la hoja sin responder.
        override fun onCleared() {
            moment = false
            withdraw()
        }

        /** «Sí, activar». */
        fun accept() {
            prefsStore.remember { it.copy(offered = true) }
            offer.value = Offer.None
            launchTolerant { turnOn() }
        }

        /** «Ahora no»: no se vuelve a ofrecer; queda la franja y el interruptor de Cuenta. */
        fun decline() {
            prefsStore.remember { it.copy(offered = true, enabled = false) }
            offer.value = Offer.None
        }

        // Un fallo del disco (también el que venga de [push]) deja los avisos como estaban; nunca cierra la app.
        private fun launchTolerant(block: suspend () -> Unit) {
            viewModelScope.launch {
                try {
                    block()
                } catch (ignored: IOException) {
                    Unit
                }
            }
        }

        /** El interruptor «Avisos de tus pedidos» (CUS-NOT-002). */
        fun toggle() {
            launchTolerant {
                val status = NotificationStatus.of(prefsStore.current(), system.value)
                if (status.on) push.optOut() else turnOn()
            }
        }

        /** «Abrir Ajustes» de la franja. */
        fun openSettings() {
            viewModelScope.launch { events.send(NotificationsEvent.OpenSettings) }
        }

        fun onPermissionResult(granted: Boolean) {
            system.value = readSystem()
            if (granted) push.refresh()
        }

        private suspend fun turnOn() {
            val status = NotificationStatus.of(prefsStore.current(), system.value)
            when (status.toggle()) {
                ToggleAction.TurnOff -> {
                    Unit
                }

                ToggleAction.TurnOn -> {
                    push.optIn()
                }

                ToggleAction.AskSystem -> {
                    prefsStore.remember { it.copy(enabled = true, systemAsked = true) }
                    events.send(NotificationsEvent.RequestPermission)
                }

                ToggleAction.OpenSettings -> {
                    // Al volver con los avisos permitidos, quedan encendidos sin otro toque.
                    prefsStore.remember { it.copy(enabled = true) }
                    events.send(NotificationsEvent.OpenSettings)
                }
            }
        }

        private fun readSystem() =
            SystemNotifications(access.permissionGranted(), access.notificationsEnabled(), sdkInt)

        private enum class Offer {
            None,

            /** Se está anotando en disco que se ofreció; todavía no se ve. */
            Preparing,
            Visible,
        }
    }
