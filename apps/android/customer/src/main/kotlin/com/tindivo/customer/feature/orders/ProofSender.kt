package com.tindivo.customer.feature.orders

import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.UploadOutcome
import kotlinx.coroutines.delay
import java.util.UUID

/** Hasta dónde llegó un envío y por qué paró. */
internal sealed interface SendStep {
    data object Done : SendStep

    /** Se paró a mitad porque la sesión cambió o se cerró, o porque el envío dejó de tener sentido. */
    data object Abandoned : SendStep

    data class Stopped(
        val problem: SendProblem,
    ) : SendStep

    /** Falló una llamada a la API; [confirming] = al confirmar, después de un PUT correcto. */
    data class ApiFailed(
        val error: AppError,
        val confirming: Boolean,
    ) : SendStep
}

/**
 * Una foto ya subida a Storage y todavía sin confirmar: el reintento la confirma sin volver a subirla. `toString` no
 * muestra ni el `Uri` de la foto ni la ruta del bucket (CAX-003).
 */
internal data class PendingConfirmation(
    val photo: String,
    val path: String,
) {
    override fun toString(): String = "PendingConfirmation($REDACTED)"
}

/**
 * El envío del comprobante, en este orden y sin saltarse ninguno: recodificar la foto, pedir la URL firmada, subirla
 * con un PUT y confirmar el `path`. Si el PUT falla, no se confirma. Si la confirmación falla después de un PUT
 * correcto, el `path` queda pendiente y el próximo envío de la misma foto solo confirma: el servidor admite repetir el
 * mismo archivo sin gastar intento (0248). Un 4xx definitivo al confirmar dice que ese `path` ya no sirve: se olvida. Un
 * 408 o un 429 no dicen nada de él: se conserva (N-1). Solo se reintenta solo, una vez, el PUT que cae por la red.
 *
 * `beforeConfirm` corre justo antes de confirmar, con la ruta: desde ahí, y hasta que conteste, el servidor puede tener la
 * captura. Si devuelve `false` (no quedó constancia en disco) no se confirma: se para con [SendProblem.NotSaved] y el `path`
 * queda pendiente, así que el reintento no la sube otra vez.
 *
 * Antes de cada paso se pregunta a `stillCurrent` (la sesión del principio sigue vigente y nada dejó el envío sin
 * sentido): si no, se para sin seguir.
 * Vive dentro de un ViewModel y se usa desde el hilo principal: no está pensado para llamadas concurrentes.
 */
internal class ProofSender(
    private val gateway: PrepayGateway,
    private val encoder: ProofImageEncoder,
) {
    private var encoded: Pair<String, ByteArray>? = null
    private var pending: PendingConfirmation? = null

    /** Olvida la foto preparada y el `path` pendiente (otra foto, la sesión terminó, o ya se envió). */
    fun forget() {
        encoded = null
        pending = null
    }

    /** Esa foto ya está subida: enviarla otra vez es confirmar la misma ruta. */
    fun resends(photo: String): Boolean = pending?.photo == photo

    suspend fun deliver(
        account: String,
        orderId: UUID,
        photo: String,
        beforeConfirm: suspend (path: String) -> Boolean = { true },
        stillCurrent: () -> Boolean,
    ): SendStep {
        val path =
            pending?.takeIf { it.photo == photo }?.path
                ?: when (val step = upload(account, orderId, photo, stillCurrent)) {
                    is Uploaded -> step.path
                    is Halted -> return step.step
                }
        val noted = stillCurrent() && beforeConfirm(path)
        if (!stillCurrent() || !noted) {
            return if (stillCurrent()) SendStep.Stopped(SendProblem.NotSaved) else SendStep.Abandoned
        }
        val result = gateway.confirm(account, orderId, path)
        return when (result) {
            is ApiResult.Success -> {
                forget()
                SendStep.Done
            }

            is ApiResult.Failure -> {
                if (result.error is AppError.Known && result.error.isDefinitiveClientError()) pending = null
                SendStep.ApiFailed(result.error, confirming = true)
            }
        }
    }

    internal sealed interface UploadResult

    /** El PUT salió bien; [path] es la ruta del bucket que se confirma. `toString` no la muestra (CAX-003). */
    internal data class Uploaded(
        val path: String,
    ) : UploadResult {
        override fun toString(): String = "Uploaded($REDACTED)"
    }

    internal data class Halted(
        val step: SendStep,
    ) : UploadResult

    private suspend fun upload(
        account: String,
        orderId: UUID,
        photo: String,
        stillCurrent: () -> Boolean,
    ): UploadResult {
        val result = encodedPhoto(photo)
        if (result !is EncodedProof.Ready) return Halted(SendStep.Stopped(result.toProblem()))
        if (!stillCurrent()) return Halted(SendStep.Abandoned)
        return putToStorage(account, orderId, photo, result.jpeg, stillCurrent)
    }

    private suspend fun putToStorage(
        account: String,
        orderId: UUID,
        photo: String,
        jpeg: ByteArray,
        stillCurrent: () -> Boolean,
    ): UploadResult {
        var result = uploadOnce(account, orderId, photo, jpeg, stillCurrent)
        var attempt = 1
        // Una caída de red se reintenta UNA vez sola (CUS-PAY-003), con otra URL firmada: la anterior es de un solo uso.
        while (result == DROPPED && attempt < MAX_UPLOAD_ATTEMPTS && stillCurrent()) {
            attempt++
            // Un respiro antes del reintento: pegado al corte casi siempre vuelve a caer. `delay` es cancelable.
            delay(RETRY_DELAY_MS)
            if (!stillCurrent()) return Halted(SendStep.Abandoned)
            result = uploadOnce(account, orderId, photo, jpeg, stillCurrent, retry = true)
        }
        return if (result == DROPPED && !stillCurrent()) Halted(SendStep.Abandoned) else result
    }

    /** Un intento: pide la URL firmada y hace el PUT. [DROPPED] es una caída de red, sin saber si el archivo llegó. */
    private suspend fun uploadOnce(
        account: String,
        orderId: UUID,
        photo: String,
        jpeg: ByteArray,
        stillCurrent: () -> Boolean,
        retry: Boolean = false,
    ): UploadResult {
        val slot =
            when (val result = gateway.uploadSlot(account, orderId)) {
                is ApiResult.Success -> {
                    result.data
                }

                is ApiResult.Failure -> {
                    return slotFailure(result.error, retry)
                }
            }
        if (!stillCurrent()) return Halted(SendStep.Abandoned)
        return when (gateway.upload(slot, jpeg)) {
            UploadOutcome.Uploaded -> {
                if (stillCurrent()) pending = PendingConfirmation(photo, slot.path)
                Uploaded(slot.path)
            }

            is UploadOutcome.Network -> {
                DROPPED
            }

            is UploadOutcome.Rejected -> {
                Halted(SendStep.Stopped(SendProblem.Generic))
            }
        }
    }

    /** En el reintento, si tampoco hay red para pedir la URL, es la misma caída: «revisa tu conexión». */
    private fun slotFailure(
        error: AppError,
        retry: Boolean,
    ): Halted =
        if (retry && error is AppError.Network) DROPPED else Halted(SendStep.ApiFailed(error, confirming = false))

    private suspend fun encodedPhoto(photo: String): EncodedProof {
        encoded?.takeIf { it.first == photo }?.let { return EncodedProof.Ready(it.second) }
        val result = encoder.encode(photo)
        if (result is EncodedProof.Ready) encoded = photo to result.jpeg
        return result
    }

    private companion object {
        /** La caída de red: si es el último intento, es lo que ve la persona; si no, [putToStorage] reintenta. */
        val DROPPED = Halted(SendStep.Stopped(SendProblem.Offline))

        /** El PUT y un único reintento automático ante una caída de red (CUS-PAY-003). */
        const val MAX_UPLOAD_ATTEMPTS = 2

        /** La pausa antes del único reintento automático. */
        const val RETRY_DELAY_MS = 1_500L
    }
}

private val ATTEMPT_IN_PATH = Regex("/attempt-(\\d+)[-.]")

/**
 * Los intentos que el servidor ya tenía al dar la ruta [path]: la arma él, `<usuario>/<pedido>/attempt-<n>-<ts>.<ext>`, y solo
 * la acepta si `n` es el intento siguiente (0248, 0302). `0` si no lo dice.
 */
internal fun attemptsBefore(path: String): Int {
    val attempt = ATTEMPT_IN_PATH.find(path)?.destructured?.component1()
    return ((attempt?.toIntOrNull() ?: 1) - 1).coerceAtLeast(0)
}

private fun EncodedProof.toProblem(): SendProblem =
    when (this) {
        EncodedProof.TooLarge -> SendProblem.TooLarge
        EncodedProof.Unreadable -> SendProblem.Unreadable
        EncodedProof.HeicUnsupported -> SendProblem.HeicUnsupported
        is EncodedProof.Ready -> SendProblem.Generic
    }
