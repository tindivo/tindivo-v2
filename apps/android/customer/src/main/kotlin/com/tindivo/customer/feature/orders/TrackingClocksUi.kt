package com.tindivo.customer.feature.orders

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.tindivo.core.designsystem.TindivoIcons
import com.tindivo.customer.R
import kotlinx.coroutines.delay
import java.time.Instant

private const val TICK_MILLIS = 1_000L

/**
 * El reloj monótono, que avanza cada segundo mientras [keepTicking] diga que el plazo corre. Se reinicia con cada [wait]
 * nuevo: si el plazo cambia dentro del mismo bloque (de validación a aceptación, por ejemplo), la cuenta nueva sigue
 * corriendo aunque el anterior ya hubiera vencido.
 */
@Composable
private fun rememberNanos(
    wait: CurrentWait,
    nanoClock: () -> Long,
    keepTicking: (Long) -> Boolean,
): State<Long> =
    produceState(initialValue = nanoClock(), wait, nanoClock) {
        value = nanoClock()
        while (keepTicking(value)) {
            delay(TICK_MILLIS)
            value = nanoClock()
        }
    }

/** La hora de ahora, que avanza cada segundo mientras [active]; con [active] en falso se queda quieta. */
@Composable
private fun rememberNow(active: Boolean): State<Instant> =
    produceState(initialValue = Instant.now(), active) {
        while (active) {
            delay(TICK_MILLIS)
            value = Instant.now()
        }
    }

/** La fase del reloj, para anunciarla a TalkBack solo cuando cambia (no cada segundo). */
private enum class WaitPhase { Counting, Urgent, Overdue }

/**
 * La espera con su sujeto, su plazo y lo que pasa si vence (CUS-TRK-005, CUS-TRK-019, tabla de Fable del 2026-12-08):
 * título, «Responde en hasta N min», «Quedan m:ss» y la nota de qué pasa si no responde. El reloj va anclado al reloj
 * monótono ([nanoClock]): la hora del aparato no lo mueve. Rojo en el último tercio y, al vencer, «Confirmando…».
 *
 * Accesibilidad: el reloj no es región viva segundo a segundo. El título es la región viva y su descripción cambia solo
 * al entrar, al pasar a urgente y al vencer, que es cuando TalkBack lo anuncia. No hay ninguna animación que reducir.
 */
@Composable
internal fun WaitBlock(
    wait: CurrentWait,
    copy: WaitCopy,
    customerPhone: String?,
    nanoClock: () -> Long = ::monotonicNanos,
) {
    val nowNanos = rememberNanos(wait, nanoClock) { waitClockOf(wait, it) !is AcceptanceClock.Overdue }.value
    val clock = waitClockOf(wait, nowNanos)
    val phase =
        when {
            clock is AcceptanceClock.Overdue -> WaitPhase.Overdue
            (clock as AcceptanceClock.Running).urgent -> WaitPhase.Urgent
            else -> WaitPhase.Counting
        }
    val title = stringResource(copy.title)
    val left =
        (clock as? AcceptanceClock.Running)?.let {
            stringResource(R.string.order_wait_left, clockLabel(it.secondsLeft))
        }
    val atUrgent = stringResource(R.string.order_wait_announce_urgent, title)
    val atOverdue = stringResource(R.string.order_wait_announce_overdue, title)
    // Sin la cifra: TalkBack leería un «Quedan 7:59» viejo. Solo cambia con la fase (urgente, vencido); el reloj se
    // lee como cualquier texto, sin región viva.
    val announcement =
        when (phase) {
            WaitPhase.Counting -> title
            WaitPhase.Urgent -> atUrgent
            WaitPhase.Overdue -> atOverdue
        }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.Bold,
            modifier =
                Modifier.semantics {
                    heading()
                    liveRegion = LiveRegionMode.Polite
                    contentDescription = announcement
                },
        )
        // Un plazo que el servidor ya da por vencido (0 min o menos) no dice «Responde en hasta 0 min».
        if (wait.totalMinutes > 0) {
            Text(
                text = stringResource(R.string.order_wait_respond, wait.totalMinutes),
                style = MaterialTheme.typography.bodyLarge,
            )
        }
        when (clock) {
            is AcceptanceClock.Running -> {
                Text(
                    text = left.orEmpty(),
                    style = MaterialTheme.typography.bodyLarge,
                    color = if (clock.urgent) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                )
            }

            AcceptanceClock.Overdue -> {
                Text(text = stringResource(R.string.order_wait_confirming), style = MaterialTheme.typography.bodyLarge)
            }
        }
        for (note in copy.notes) {
            val shown = if (note.usesPhone && customerPhone == null) note.withoutPhone() else note
            Text(
                text =
                    if (shown.usesPhone) {
                        stringResource(
                            shown.res,
                            customerPhone.orEmpty(),
                        )
                    } else {
                        stringResource(shown.res)
                    },
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** «Llega en 18–25 min»: siempre un rango, nunca una hora exacta (CUS-TRK-004). */
@Composable
internal fun EtaLine(order: OrderDetailUi) {
    val now = rememberNow(active = order.etaStage != EtaStage.Finished).value
    val atDoor = order.driver?.atDoor == true
    val eta = etaOf(order.etaStage, order.isPickup, atDoor, order.estimatedReadyAt, order.travel, now) ?: return
    val text =
        when (eta) {
            EtaView.Ready -> stringResource(R.string.order_eta_ready)
            EtaView.Anytime -> stringResource(R.string.order_eta_anytime)
            is EtaView.Single -> stringResource(R.string.order_eta_single, eta.minutes)
            is EtaView.Range -> stringResource(R.string.order_eta_range, eta.min, eta.max)
        }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(
            TindivoIcons.Schedule,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
        )
        Text(text = text, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
    }
}

/** Mientras [keepOn], la pantalla no se apaga (CUS-TRK-012); al salir o al terminar el pedido, vuelve a lo normal. */
@Composable
internal fun KeepScreenOn(keepOn: Boolean) {
    val view = LocalView.current
    DisposableEffect(view, keepOn) {
        view.keepScreenOn = keepOn
        onDispose { view.keepScreenOn = false }
    }
}
