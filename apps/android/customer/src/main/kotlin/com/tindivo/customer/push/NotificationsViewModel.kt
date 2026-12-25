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
)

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
        private val sheet = MutableStateFlow(false)

        /** Sube con cada estado del pedido: una decisión de mostrar la hoja tomada con un número anterior ya no vale. */
        private var offerTurn = 0

        /** Ya respondió la hoja en esta pantalla: no vuelve a salir aunque el disco no haya podido guardarlo. */
        private var answered = false
        private val events = Channel<NotificationsEvent>(Channel.BUFFERED)

        val event: Flow<NotificationsEvent> = events.receiveAsFlow()

        val state: StateFlow<NotificationsUi> =
            combine(prefsStore.observed(), system, sheet) { prefs, sys, visible ->
                NotificationsUi(prefs?.let { NotificationStatus.of(it, sys) }, visible)
            }.stateIn(viewModelScope, SharingStarted.Eagerly, NotificationsUi())

        fun onResume() {
            system.value = readSystem()
        }

        /**
         * El detalle mostró un pedido con [status] (vacío si ya no hay un pedido que mostrar): si es el momento y nunca
         * se ofreció, sale la hoja (una sola vez). Si el pedido deja de estar vivo (cancelado, entregado o un estado que
         * esta versión no conoce), la hoja se retira sin contar como respuesta, y una decisión pendiente de mostrarla
         * (la lectura de preferencias aún en vuelo) ya no la muestra.
         */
        fun onOrderStatus(status: String) {
            if (!pushOfferMoment(status)) {
                offerTurn++
                sheet.value = false
                return
            }
            if (sheet.value || answered) return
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
                    prefsStore.update { it.copy(offered = true) }
                } else {
                    sheet.value = true
                }
            }
        }

        /** «Sí, activar». */
        fun accept() {
            sheet.value = false
            answered = true
            launchTolerant {
                saveAnswer { it.copy(offered = true) }
                turnOn()
            }
        }

        /** «Ahora no»: no se vuelve a ofrecer; queda la franja y el interruptor de Cuenta. */
        fun decline() {
            sheet.value = false
            answered = true
            launchTolerant { saveAnswer { it.copy(offered = true, enabled = false) } }
        }

        // La respuesta se guarda aunque la pantalla se cierre en ese instante: si no, la hoja volvería a salir.
        private suspend fun saveAnswer(answer: (NotificationPrefs) -> NotificationPrefs) =
            withContext(NonCancellable) { save(answer) }

        // Si el disco no deja guardar, lo que la persona pidió sigue: se le volverá a preguntar en otra ocasión.
        private suspend fun save(change: (NotificationPrefs) -> NotificationPrefs) {
            try {
                prefsStore.update(change)
            } catch (ignored: IOException) {
                Unit
            }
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
                    save { it.copy(enabled = true, systemAsked = true) }
                    events.send(NotificationsEvent.RequestPermission)
                }

                ToggleAction.OpenSettings -> {
                    // Al volver con los avisos permitidos, quedan encendidos sin otro toque.
                    save { it.copy(enabled = true) }
                    events.send(NotificationsEvent.OpenSettings)
                }
            }
        }

        private fun readSystem() =
            SystemNotifications(access.permissionGranted(), access.notificationsEnabled(), sdkInt)
    }
