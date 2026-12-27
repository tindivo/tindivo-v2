package com.tindivo.customer.feature.orders

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.core.network.UploadOutcome
import com.tindivo.core.network.generated.model.GetPrepayInfo200ResponseData
import com.tindivo.customer.feature.deleteaccount.FlakyDataStore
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

/**
 * C1D-003, el camino hermano: quien tocó enviar una captura quizá ya transfirió, aunque la captura no saliera del celular o
 * el servidor dijera que no. Queda anotado antes de la primera petición, y desde ahí no se enseña a quién pagar hasta que el
 * servidor lo aclare o la persona diga que no pagó. Se puede reintentar, y no se dice que no se sabe si llegó. Cada [open]
 * es volver a abrir el pedido; con el mismo [ProofDoubts], otra pantalla de la misma app.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayTriedProofTest : PrepayHarness() {
    private val memory = MemoryDataStore(ProofDoubtsSnapshot())
    private val disk = FlakyDataStore(memory)
    private val opened = mutableListOf<Env>()

    /** Las dos formas de pagar por adelantado: el turno del detalle y la oferta que manda `prepay-info`. */
    private enum class Mode(
        val turn: PaymentTurn,
        val optional: Boolean,
    ) {
        Prepaid(PaymentTurn("awaiting_payment", 0), optional = false),
        Optional(PaymentTurn("preparing", 0, prepaid = false), optional = true),
    }

    private fun Mode.info(
        attempt: Int = 0,
        proof: String? = null,
        verifiedAt: String? = null,
        status: String = turn.status,
        offered: Boolean = true,
    ): ApiResult<GetPrepayInfo200ResponseData> =
        ApiResult.Success(
            prepayInfo(
                status = status,
                proofOptional = optional && offered,
                canUploadProof = offered && proof != "pending" && verifiedAt == null,
                proofAttempt = attempt,
                paymentProofStatus = proof,
                paymentVerifiedAt = verifiedAt,
            ),
        )

    private fun TestScope.open(
        mode: Mode,
        answer: ApiResult<GetPrepayInfo200ResponseData> = mode.info(),
        doubts: ProofDoubts = ProofDoubts(disk),
        turn: PaymentTurn = mode.turn,
    ): Env {
        val env = Env(this, doubts = doubts)
        opened += env
        env.gateway.infoResult = answer
        env.detail(turn)
        env.viewModel.load()
        runCurrent()
        return env
    }

    private fun Env.detail(turn: PaymentTurn) =
        viewModel.onPaymentWait(if (turn.prepaid) paymentWait(remainingSeconds = 600) else null, turn)

    private fun TestScope.send(
        env: Env,
        photo: String = PHOTO_A,
    ) {
        env.viewModel.onPhotoPicked(photo)
        env.viewModel.send()
        runCurrent()
        // El único reintento automático de una subida que se corta.
        advanceTimeBy(RETRY_MILLIS)
        runCurrent()
    }

    private fun <T> offline(): ApiResult<T> = ApiResult.Failure(AppError.Network(IOException("sin red")))

    private fun <T> refusal(
        status: Int,
        code: ApiErrorCode,
    ): ApiResult<T> = ApiResult.Failure(AppError.Known(code, status, "no"))

    /** Todo lo que puede dejar una captura sin salir, o con un «no» del servidor. */
    private val failures =
        mapOf<String, Env.() -> Unit>(
            "sin red al pedir la URL" to { gateway.slotResults += offline() },
            "409 al pedir la URL" to {
                gateway.slotResults += refusal(409, ApiErrorCode.InvalidStateTransition)
            },
            "la subida se corta" to {
                gateway.uploadOutcomes += List(2) { UploadOutcome.Network(IOException("sin red")) }
            },
            "la foto no se puede leer" to { encoder.result = { EncodedProof.Unreadable } },
            "409 al confirmar" to {
                gateway.confirmResults += refusal(409, ApiErrorCode.InvalidStateTransition)
            },
            "422 al confirmar" to { gateway.confirmResults += refusal(422, ApiErrorCode.ValidationError) },
        )

    private suspend fun TestScope.finish() {
        opened.forEach { it.store.signOutLocally(PREPAY_ACCOUNT) }
        runCurrent()
    }

    /** No se enseña a quién pagar, y tampoco se dice que no se sabe si llegó: se sabe que no. */
    private fun assertHeld(
        label: String,
        env: Env,
    ) {
        assertFalse("$label manda pagar: ${env.state}", env.state.info is PrepayInfoState.Ready && !env.state.inDoubt)
        assertFalse("$label dice que no se sabe si llego", env.state.proofUncertain)
    }

    private fun assertNeverPayable(
        label: String,
        env: Env,
    ) = assertTrue(
        "$label manda pagar: ${env.state}",
        env.seen.none { it.info is PrepayInfoState.Ready && !it.inDoubt && it.send !is SendState.Sent },
    )

    @Test
    fun `una captura que no salio o que el servidor nego no manda pagar, ni al reabrir ni al volver la oferta`() =
        runTest(dispatcher) {
            for (mode in Mode.entries) {
                for ((failure, provoke) in failures) {
                    val label = "$mode, $failure"
                    memory.data.value = ProofDoubtsSnapshot()
                    val env = open(mode)
                    provoke(env)
                    send(env)

                    assertHeld(label, env)
                    assertEquals(label, emptyList<ProofDoubt>(), memory.data.value.doubts)
                    env.viewModel.load()
                    runCurrent()
                    assertHeld("$label, releído", env)
                    assertTrue("$label sin salida", env.state.showsProofPicker)

                    assertNeverPayable("$label, reabierto", open(mode))
                    assertHeld("$label, retirada", open(mode, mode.info(offered = false)))
                    val back = open(mode)
                    assertNeverPayable("$label, de vuelta", back)
                    assertTrue(label, back.state.canSayNotPaid)
                }
            }
            finish()
        }

    @Test
    fun `queda anotado antes de la primera peticion, y sobrevive a que muera la app a mitad`() =
        runTest(dispatcher) {
            for (mode in Mode.entries) {
                for (step in listOf("uploadSlot", "upload")) {
                    memory.data.value = ProofDoubtsSnapshot()
                    val env = open(mode)
                    env.gates.hold(step)
                    send(env)
                    assertEquals("$mode, $step", 1, env.gateway.count(step))

                    val reopened = open(mode)

                    assertNeverPayable("$mode, $step", reopened)
                    assertHeld("$mode, $step", reopened)
                }
            }
            finish()
        }

    @Test
    fun `mientras se envia tampoco se ensena a quien pagar`() =
        runTest(dispatcher) {
            val env = open(Mode.Prepaid)
            env.gates.hold("upload")
            send(env)

            assertEquals(SendState.Sending, env.state.send)
            assertTrue(env.state.inDoubt)
        }

    @Test
    fun `sin poder anotarlo no sale ninguna peticion, y reintentar la envia`() =
        runTest(dispatcher) {
            val env = open(Mode.Prepaid)
            disk.failWrites = true
            send(env)

            assertEquals(SendState.Failed(SendProblem.NotSaved), env.state.send)
            assertEquals(0, env.gateway.count("uploadSlot"))
            assertHeld("sin anotar", env)
            assertEquals(PHOTO_A, env.state.photo)

            disk.failWrites = false
            env.viewModel.send()
            runCurrent()
            assertEquals(SendState.Sent, env.state.send)
        }

    @Test
    fun `se puede reintentar la misma captura u otra, y al llegar no queda nada anotado`() =
        runTest(dispatcher) {
            for (mode in Mode.entries) {
                for (photo in listOf(PHOTO_A, PHOTO_B)) {
                    memory.data.value = ProofDoubtsSnapshot()
                    val env = open(mode)
                    env.gateway.slotResults += offline()
                    send(env)
                    assertEquals(PHOTO_A, env.state.photo)
                    assertEquals(SendState.Failed(SendProblem.Offline), env.state.send)

                    send(env, photo)

                    assertEquals("$mode", SendState.Sent, env.state.send)
                    assertEquals("$mode", 1, env.gateway.confirmedPaths.size)
                    assertFalse("$mode", env.state.inDoubt)
                    assertEquals("$mode", emptyList<UnsavedOrder>(), memory.data.value.unsaved)
                }
            }
            finish()
        }

    @Test
    fun `rechazada la primera se puede pagar otra vez, y la segunda que no sale tambien queda protegida`() =
        runTest(dispatcher) {
            for (mode in Mode.entries) {
                memory.data.value = ProofDoubtsSnapshot()
                val rejected = mode.info(attempt = 1, proof = "rejected")
                val turn = mode.turn.copy(proofAttempts = 1)
                // La primera falla al subir, se reintenta, llega y el negocio la rechaza: ese intento ya pasó.
                val first = open(mode)
                first.gateway.slotResults += offline()
                send(first)
                send(first)
                assertEquals("$mode", SendState.Sent, first.state.send)
                val second = open(mode, rejected, turn = turn)
                assertTrue("$mode", second.state.info is PrepayInfoState.Ready)
                assertFalse("$mode: el segundo intento es legítimo", second.state.inDoubt)

                second.gateway.slotResults += offline()
                send(second)
                assertHeld("$mode, segunda", second)
                // El rechazo de la primera no dice nada de la segunda, venga de donde venga.
                second.detail(turn.copy(paid = false))
                second.viewModel.load()
                runCurrent()
                assertHeld("$mode, segunda releída", second)
                assertNeverPayable("$mode, segunda reabierta", open(mode, rejected, turn = turn))

                second.gateway.slotResults += ApiResult.Success(prepaySlot(prepayPath(2)))
                send(second)
                assertEquals("$mode", SendState.Sent, second.state.send)
                assertEquals("$mode", emptyList<UnsavedOrder>(), memory.data.value.unsaved)
            }
            finish()
        }

    @Test
    fun `aclarar la primera captura no borra lo que quedo de la segunda`() =
        runTest(dispatcher) {
            val rejected = Mode.Prepaid.info(attempt = 1, proof = "rejected")
            val env = open(Mode.Prepaid, rejected, turn = Mode.Prepaid.turn.copy(proofAttempts = 1))
            env.gateway.slotResults += offline()
            send(env)

            ProofDoubts(disk).settle(PREPAY_ACCOUNT, ORDER_ID, seen = 1) { true }

            assertEquals(ProofRecord.Lost, ProofDoubts(disk).open(PREPAY_ACCOUNT, ORDER_ID))
        }

    @Test
    fun `la cierran la captura vista, el pago confirmado, el pedido terminado o decir que no se pago`() =
        runTest(dispatcher) {
            for (mode in Mode.entries) {
                val ways =
                    mapOf<String, (Env) -> Unit>(
                        "en revisión" to { it.gateway.infoResult = mode.info(attempt = 1, proof = "pending") },
                        "confirmado" to { it.gateway.infoResult = mode.info(verifiedAt = "2026-11-10T15:00:00Z") },
                        "cancelado" to { it.gateway.infoResult = mode.info(status = "cancelled") },
                        "detalle pagado" to { it.detail(mode.turn.copy(paid = true)) },
                        "detalle entregado" to { it.detail(mode.turn.copy(status = "delivered")) },
                        "no pagué" to { it.viewModel.onNotPaidYet() },
                    )
                for ((label, close) in ways) {
                    memory.data.value = ProofDoubtsSnapshot()
                    val first = open(mode)
                    first.gateway.slotResults += offline()
                    send(first)
                    val env = open(mode)
                    assertHeld("$mode, $label", env)

                    close(env)
                    runCurrent()
                    env.viewModel.load()
                    runCurrent()

                    assertFalse("$mode, $label", env.state.inDoubt)
                    assertEquals("$mode, $label", emptyList<UnsavedOrder>(), memory.data.value.unsaved)
                }
            }
            finish()
        }

    // --- Dos pantallas del mismo pedido, sin esperar a la siguiente lectura del servidor. ---

    @Test
    fun `otra pantalla ya abierta deja de mandar pagar en cuanto esta lo anota`() =
        runTest(dispatcher) {
            val doubts = ProofDoubts(disk)
            val visible = open(Mode.Prepaid, doubts = doubts)
            val sending = open(Mode.Prepaid, doubts = doubts)
            sending.gates.hold("uploadSlot")
            send(sending)

            assertHeld("la otra", visible)
            assertEquals(1, visible.gateway.count("info"))
        }

    @Test
    fun `si la otra pantalla logra enviarla, esta pregunta al servidor antes de volver a ofrecer nada`() =
        runTest(dispatcher) {
            for (mode in Mode.entries) {
                memory.data.value = ProofDoubtsSnapshot()
                val doubts = ProofDoubts(disk)
                val below = open(mode, doubts = doubts)
                below.gateway.slotResults += offline()
                send(below)
                val failedAt = below.seen.size
                below.gateway.infoResult = mode.info(attempt = 1, proof = "pending")

                send(open(mode, doubts = doubts))
                below.viewModel.onForeground()
                runCurrent()

                assertTrue(
                    "$mode",
                    below.seen.drop(failedAt).none {
                        val details = (it.info as? PrepayInfoState.Ready)?.details
                        details != null && !details.proofInReview && !it.inDoubt
                    },
                )
                assertEquals("$mode", emptyList<UnsavedOrder>(), memory.data.value.unsaved)
            }
            finish()
        }

    private companion object {
        const val RETRY_MILLIS = 1_600L
    }
}
