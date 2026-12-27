package com.tindivo.customer.feature.orders

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.UploadOutcome
import com.tindivo.core.network.generated.model.GetPrepayInfo200ResponseData
import com.tindivo.customer.push.MemoryDataStore
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import kotlin.time.Duration.Companion.minutes

/**
 * El mismo pedido abierto en varios aparatos (C1D-003). Lo que pase con la captura de OTRO no dice nada de lo que se quiso
 * mandar desde este: quien tocó enviar aquí quizá volvió a transferir, y no se le enseña a quién pagar hasta que conste que
 * lo que se resolvió es SU envío, o diga que no pagó. El servidor es el de verdad en pequeño: dos intentos, una captura en
 * revisión a la vez, la ruta dice el intento y repetir la misma no gasta otro.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayManyDevicesTest : PrepayHarness() {
    private val memory = MemoryDataStore(ProofDoubtsSnapshot())
    private val opened = mutableListOf<Env>()

    private class Server(
        val optional: Boolean,
    ) {
        var attempts = 0
        var path: String? = null
        var inReview = false
        val received = mutableSetOf<String>()
        private var slots = 0

        val finished: Boolean
            get() = !optional && attempts == MAX_ATTEMPTS && !inReview

        /** Una ruta nueva cada vez: dos aparatos con el mismo intento no comparten archivo. */
        fun slot(): String? =
            if (inReview || attempts == MAX_ATTEMPTS) {
                null
            } else {
                "$PREPAY_ACCOUNT/$ORDER_ID/attempt-${attempts + 1}-${++slots}.jpg"
            }

        fun confirm(proof: String): Boolean {
            if (proof == path) return true
            if (inReview || attempts == MAX_ATTEMPTS || attemptsBefore(proof) != attempts) return false
            attempts++
            path = proof
            inReview = true
            received += proof
            return true
        }

        fun reject() {
            inReview = false
        }

        fun status(): String =
            when {
                finished -> "cancelled"
                optional -> "preparing"
                inReview -> "validando"
                else -> "awaiting_payment"
            }

        fun turn() = PaymentTurn(status(), attempts, prepaid = !optional)

        fun info(): ApiResult<GetPrepayInfo200ResponseData> =
            ApiResult.Success(
                prepayInfo(
                    status = status(),
                    proofOptional = optional,
                    canUploadProof = !inReview && attempts < MAX_ATTEMPTS,
                    proofAttempt = attempts,
                    paymentProofStatus = if (inReview) "pending" else "rejected".takeIf { attempts > 0 },
                    proofPath = path,
                ),
            )
    }

    /** Lo que puede pasar. Los de este aparato que empiezan por «envío» son la persona tocando «Enviar comprobante». */
    private enum class Step(
        val isSend: Boolean = false,
    ) {
        SendWithoutUrl(isSend = true),
        SendCutUploading(isSend = true),
        SendRefused(isSend = true),
        SendLostGoing(isSend = true),
        SendLostComing(isSend = true),
        SendReceived(isSend = true),
        OtherSends,
        Rejected,
        Read,
        Detail,
        Reopen,
    }

    private fun <T> offline(): ApiResult<T> = ApiResult.Failure(AppError.Network(IOException("sin red")))

    private fun <T> refusal(status: Int): ApiResult<T> =
        ApiResult.Failure(AppError.Known(ApiErrorCode.ValidationError, status, "no"))

    private fun TestScope.open(server: Server): Env {
        val env = Env(this, doubts = ProofDoubts(memory))
        opened += env
        env.gateway.infoResult = server.info()
        env.detail(server)
        env.viewModel.load()
        runCurrent()
        return env
    }

    private fun Env.detail(server: Server) {
        val waits = server.status() == "awaiting_payment"
        viewModel.onPaymentWait(if (waits) paymentWait(remainingSeconds = 600) else null, server.turn())
    }

    /** Toca enviar, con la suerte que diga [step]. Devuelve la ruta que le dio el servidor, si llegó a darla. */
    private fun TestScope.send(
        env: Env,
        server: Server,
        step: Step,
    ): String? {
        val gateway = env.gateway
        var path: String? = null
        gateway.slotResults.clear()
        gateway.uploadOutcomes.clear()
        gateway.confirmResults.clear()
        gateway.onStep = { at ->
            when (at) {
                "uploadSlot" -> {
                    val slot = server.slot().takeUnless { step == Step.SendWithoutUrl }
                    path = slot
                    gateway.slotResults +=
                        when {
                            slot != null -> ApiResult.Success(prepaySlot(slot))
                            step == Step.SendWithoutUrl -> offline()
                            else -> refusal(CONFLICT)
                        }
                }

                "upload" -> {
                    if (step == Step.SendCutUploading) {
                        gateway.uploadOutcomes += UploadOutcome.Network(IOException("sin red"))
                    }
                }

                "confirm" -> {
                    val proof = gateway.confirmedPaths.last()
                    path = proof
                    gateway.confirmResults +=
                        when (step) {
                            Step.SendRefused -> {
                                refusal(UNPROCESSABLE)
                            }

                            Step.SendLostGoing -> {
                                offline()
                            }

                            else -> {
                                val accepted = server.confirm(proof)
                                when {
                                    step == Step.SendLostComing -> offline()
                                    accepted -> ApiResult.Success(Unit)
                                    else -> refusal(CONFLICT)
                                }
                            }
                        }
                    gateway.infoResult = server.info()
                }
            }
        }
        env.viewModel.send()
        runCurrent()
        // El único reintento automático de una subida que se corta.
        advanceTimeBy(RETRY_MILLIS)
        runCurrent()
        return path
    }

    private val PrepayUiState.payable: Boolean
        get() = info is PrepayInfoState.Ready && !inDoubt && send !is SendState.Sent && send !is SendState.Sending

    /** Corre [steps] y falla si, con el último envío de aquí sin llegar al servidor, alguna pantalla mandó pagar. */
    private fun TestScope.play(
        optional: Boolean,
        steps: List<Step>,
    ) {
        memory.data.value = ProofDoubtsSnapshot()
        val server = Server(optional)
        var env = open(server)
        var sent = false
        var path: String? = null
        for (step in steps) {
            var from = env.seen.size
            when {
                step.isSend -> {
                    env.viewModel.onPhotoPicked(if (sent) PHOTO_B else PHOTO_A)
                    if (!env.state.canSend) return
                    sent = true
                    path = send(env, server, step)
                }

                step == Step.OtherSends -> {
                    server.confirm(server.slot() ?: return)
                }

                step == Step.Rejected -> {
                    if (!server.inReview) return
                    server.reject()
                }

                step == Step.Read -> {
                    env.gateway.infoResult = server.info()
                    env.viewModel.load()
                    runCurrent()
                }

                step == Step.Detail -> {
                    env.gateway.infoResult = server.info()
                    env.detail(server)
                    runCurrent()
                }

                else -> {
                    env = open(server)
                    from = 0
                }
            }
            val closed = path in server.received || server.finished
            if (sent && !closed) assertNeverPayable(env, step, from, "opcional=$optional, $steps")
        }
    }

    /** Ni al final del paso ni en ningún estado intermedio; al enviar, los de antes de tocar el botón no cuentan. */
    private fun assertNeverPayable(
        env: Env,
        step: Step,
        from: Int,
        label: String,
    ) {
        val shown = env.seen.drop(from).firstOrNull { it.payable && !step.isSend } ?: env.state
        assertFalse("$label manda pagar tras $step: $shown", shown.payable)
    }

    private suspend fun TestScope.finish() {
        opened.forEach { it.store.signOutLocally(PREPAY_ACCOUNT) }
        opened.clear()
        runCurrent()
    }

    @Test
    fun `lo que se resuelva en otro aparato nunca vuelve a mandar pagar a quien quiso enviar desde aqui`() =
        runTest(dispatcher, timeout = 5.minutes) {
            var plays = listOf(emptyList<Step>())
            repeat(LENGTH) {
                plays = plays.flatMap { play -> Step.entries.filter { it != play.lastOrNull() }.map { play + it } }
            }
            for (optional in listOf(false, true)) {
                for (steps in plays.filter { play -> play.any { it.isSend } }) {
                    play(optional, steps)
                    finish()
                }
            }
        }

    @Test
    fun `otro gasto el primero y lo rechazaron, aqui se transfiere otra vez y la subida falla`() =
        runTest(dispatcher) {
            for (failure in listOf(Step.SendWithoutUrl, Step.SendCutUploading, Step.SendRefused)) {
                for (optional in listOf(false, true)) {
                    memory.data.value = ProofDoubtsSnapshot()
                    val server = Server(optional)
                    val here = open(server)
                    server.confirm(checkNotNull(server.slot()))
                    server.reject()

                    here.viewModel.onPhotoPicked(PHOTO_A)
                    send(here, server, failure)
                    here.gateway.infoResult = server.info()
                    here.detail(server)
                    here.viewModel.load()
                    runCurrent()

                    val label = "$failure, opcional=$optional"
                    assertTrue(label, here.state.info is PrepayInfoState.Ready)
                    assertTrue(label, here.state.inDoubt)
                    val reopened = open(server)
                    assertTrue("$label, reabierto", reopened.state.inDoubt)

                    // La salida la da la persona.
                    assertTrue(label, reopened.state.canSayNotPaid)
                    reopened.viewModel.onNotPaidYet()
                    runCurrent()
                    assertFalse(label, reopened.state.inDoubt)
                    finish()
                }
            }
        }

    @Test
    fun `la captura de otro gasta el intento de la que aqui quedo sin respuesta - ya no puede llegar`() =
        runTest(dispatcher) {
            for (optional in listOf(false, true)) {
                memory.data.value = ProofDoubtsSnapshot()
                val server = Server(optional)
                val here = open(server)
                here.viewModel.onPhotoPicked(PHOTO_A)
                send(here, server, Step.SendLostGoing)
                assertTrue(here.state.proofUncertain)

                server.confirm(checkNotNull(server.slot()))
                val during = open(server)
                if (optional) assertEquals(SendState.Sent, during.state.send)
                server.reject()
                val after = open(server)

                assertTrue("opcional=$optional", after.state.inDoubt)
                assertFalse("opcional=$optional: ya se sabe que no llegó", after.state.proofUncertain)
                assertTrue("opcional=$optional", after.state.canSayNotPaid)
                finish()
            }
        }

    @Test
    fun `si la rechazada es la de este envio, se vuelve a ensenar como pagar`() =
        runTest(dispatcher) {
            for (optional in listOf(false, true)) {
                for (step in listOf(Step.SendLostComing, Step.SendReceived)) {
                    memory.data.value = ProofDoubtsSnapshot()
                    val server = Server(optional)
                    val here = open(server)
                    here.viewModel.onPhotoPicked(PHOTO_A)
                    send(here, server, step)
                    server.reject()

                    assertFalse("$step, opcional=$optional", open(server).state.inDoubt)
                    assertEquals(emptyList<UnsavedOrder>(), memory.data.value.unsaved)
                    finish()
                }
            }
        }

    private companion object {
        const val MAX_ATTEMPTS = 2
        const val LENGTH = 4
        const val RETRY_MILLIS = 1_600L
        const val CONFLICT = 409
        const val UNPROCESSABLE = 422
    }
}
