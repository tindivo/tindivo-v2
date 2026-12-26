package com.tindivo.customer.feature.orders

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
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

/**
 * C1D-003 (Codex, Ronda 3): que el servidor deje de ofrecer el pago no dice qué pasó con una captura en duda. El negocio
 * puede quedarse un rato sin poder confirmar ingresos (`proofOptional` pasa a `false` con el pedido igual que antes) y la
 * oferta vuelve después: quien ya transfirió no puede encontrarse otra vez a quién pagar. La duda la cierran solo el pago
 * confirmado, la captura vista por el servidor o el pedido terminado. Cada [open] es volver a abrir el pedido.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayOfferReturnsTest : PrepayHarness() {
    private val memory = MemoryDataStore(ProofDoubtsSnapshot())
    private val doubt = ProofDoubt(PREPAY_ACCOUNT, ORDER_ID.toString(), attempt = 0)
    private val noted = ProofDoubtsSnapshot(doubts = listOf(doubt))
    private val lost = ProofDoubtsSnapshot(lost = true)
    private val cooking = PaymentTurn("preparing", 0, prepaid = false)
    private val awaiting = PaymentTurn("awaiting_payment", 0)
    private val opened = mutableListOf<Env>()

    private val offered = info()

    /** Lo que manda `prepayProofState` con `confirmable=false`: ni oferta ni permiso de subir; lo demás, igual. */
    private val withdrawn = info(optional = false, canUpload = false)

    private fun info(
        status: String = "preparing",
        optional: Boolean = true,
        canUpload: Boolean = true,
        attempt: Int = 0,
        proof: String? = null,
        verifiedAt: String? = null,
    ): ApiResult<GetPrepayInfo200ResponseData> =
        ApiResult.Success(
            prepayInfo(
                status = status,
                proofOptional = optional,
                canUploadProof = canUpload,
                proofAttempt = attempt,
                paymentProofStatus = proof,
                paymentVerifiedAt = verifiedAt,
            ),
        )

    private fun TestScope.open(
        answer: ApiResult<GetPrepayInfo200ResponseData>,
        turn: PaymentTurn = cooking,
        doubts: ProofDoubts = ProofDoubts(memory),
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

    private fun TestScope.sendLosingTheAnswer(env: Env) {
        env.viewModel.onPhotoPicked(PHOTO_A)
        env.gateway.confirmResults += ApiResult.Failure(AppError.Network(IOException("sin red")))
        env.viewModel.send()
        runCurrent()
    }

    private fun TestScope.poll(
        env: Env,
        answer: ApiResult<GetPrepayInfo200ResponseData>,
    ) {
        env.gateway.infoResult = answer
        advanceTimeBy(ORDER_POLL_MILLIS)
        runCurrent()
    }

    /** Termina los ViewModel: sus sondeos no deben seguir avanzando el tiempo virtual. */
    private suspend fun TestScope.finish() {
        opened.forEach { it.store.signOutLocally(PREPAY_ACCOUNT) }
        runCurrent()
    }

    /** Ningún estado publicado enseñó a quién pagar sin avisar de la duda. */
    private fun assertNeverPayable(
        label: String,
        env: Env,
    ) = assertTrue(
        "$label manda pagar: ${env.state} ${memory.data.value}",
        env.seen.none { it.info is PrepayInfoState.Ready && !it.inDoubt && it.send !is SendState.Sent },
    )

    @Test
    fun `la oferta que se va y vuelve no borra la captura en duda, ni con la pantalla abierta ni al reabrir`() =
        runTest(dispatcher) {
            val env = open(offered)
            sendLosingTheAnswer(env)
            assertEquals(listOf(doubt), memory.data.value.doubts)
            val sentAt = env.seen.size - 1

            poll(env, withdrawn)
            assertEquals(PrepayInfoState.NotAwaiting, env.state.info)
            assertEquals("retirada", listOf(doubt), memory.data.value.doubts)
            assertTrue(env.state.proofUncertain)

            // Vuelve sin salir del pedido: se pregunta mientras dure la duda.
            poll(env, offered)
            assertTrue(env.state.info is PrepayInfoState.Ready)
            assertTrue(env.state.proofUncertain)
            assertTrue(env.seen.drop(sentAt).none { it.info is PrepayInfoState.Ready && !it.inDoubt })

            val reopened = open(offered)
            assertTrue(reopened.state.proofUncertain)
            assertNeverPayable("reabierto", reopened)
            assertEquals(listOf(doubt), memory.data.value.doubts)
            finish()
        }

    @Test
    fun `cerrar y reabrir con la oferta retirada tampoco la borra, conste la captura o se haya perdido el registro`() =
        runTest(dispatcher) {
            for ((label, record) in mapOf("anotada" to noted, "registro perdido" to lost)) {
                memory.data.value = record
                assertNeverPayable(label, open(offered))

                val during = open(withdrawn)
                assertEquals(label, PrepayInfoState.NotAwaiting, during.state.info)
                assertTrue(label, during.state.inDoubt)

                val after = open(offered)
                assertTrue(label, after.state.info is PrepayInfoState.Ready)
                assertTrue(label, after.state.inDoubt)
                assertNeverPayable(label, after)
                assertEquals(label, record.doubts, memory.data.value.doubts)
                assertEquals(label, emptyList<SettledOrder>(), memory.data.value.settled)
            }
            finish()
        }

    @Test
    fun `si la oferta ya no esta al releer tras el envio, la duda sigue`() =
        runTest(dispatcher) {
            val env = open(offered)
            env.gateway.infoResult = withdrawn
            sendLosingTheAnswer(env)

            assertEquals(PrepayInfoState.NotAwaiting, env.state.info)
            assertTrue(env.state.proofUncertain)
            assertNeverPayable("reabierto", open(offered))
            finish()
        }

    @Test
    fun `otra pantalla del pedido que ve la oferta retirada no borra la duda de esta`() =
        runTest(dispatcher) {
            val doubts = ProofDoubts(memory)
            val other = open(offered, doubts = doubts)
            sendLosingTheAnswer(open(offered, doubts = doubts))

            other.gateway.infoResult = withdrawn
            other.viewModel.load()
            runCurrent()

            assertEquals(listOf(doubt), memory.data.value.doubts)
            finish()
        }

    @Test
    fun `en el prepago, dejar de ofrecer el pago sin decir por que tampoco la borra`() =
        runTest(dispatcher) {
            val back = info(status = "awaiting_payment", optional = false)
            val unexplained =
                mapOf(
                    "sin permiso de subir" to info(status = "awaiting_payment", optional = false, canUpload = false),
                    "estado desconocido" to info(status = "en_pausa", optional = false, canUpload = false),
                )
            for ((label, answer) in unexplained) {
                for (record in listOf(noted, lost)) {
                    memory.data.value = record

                    val during = open(answer, awaiting)
                    assertEquals(label, PrepayInfoState.NotAwaiting, during.state.info)
                    assertTrue(label, during.state.inDoubt)

                    assertNeverPayable(label, open(back, awaiting))
                    assertEquals(label, record.doubts, memory.data.value.doubts)
                }
            }
        }

    @Test
    fun `el detalle con un estado que la app no conoce no la borra, ni en la pantalla ni en el disco`() =
        runTest(dispatcher) {
            val back = info(status = "awaiting_payment", optional = false)
            for (record in listOf(noted, lost)) {
                memory.data.value = record
                val env = open(back, awaiting)

                env.detail(PaymentTurn("en_pausa", 0))
                runCurrent()
                assertTrue(env.state.inDoubt)

                env.detail(awaiting)
                env.viewModel.load()
                runCurrent()
                assertNeverPayable("vuelve", env)
                assertNeverPayable("reabierto", open(back, awaiting))
            }
        }

    @Test
    fun `un detalle atrasado, de antes de que el negocio aceptara, no borra una captura que si se mando`() =
        runTest(dispatcher) {
            for (status in listOf("pending_acceptance", "validando")) {
                memory.data.value = noted
                val env = Env(this, doubts = ProofDoubts(memory))
                runCurrent()

                env.viewModel.onPaymentWait(null, PaymentTurn(status, 0))
                runCurrent()

                assertEquals(status, listOf(doubt), memory.data.value.doubts)
            }
        }

    @Test
    fun `un 409 a otro envio retira la oferta y conserva la duda, tambien en la pantalla`() =
        runTest(dispatcher) {
            memory.data.value = noted
            val back = info(status = "awaiting_payment", optional = false)
            val env = open(back, awaiting)
            env.viewModel.onPhotoPicked(PHOTO_B)
            env.gateway.confirmResults +=
                ApiResult.Failure(AppError.Known(ApiErrorCode.InvalidStateTransition, 409, "Ya no espera el pago"))
            env.viewModel.send()
            runCurrent()

            assertEquals(PrepayInfoState.NotAwaiting, env.state.info)
            assertTrue(env.state.proofUncertain)
            assertEquals(listOf(doubt), memory.data.value.doubts)
            env.viewModel.load()
            runCurrent()
            assertNeverPayable("vuelve", env)
        }

    // --- El caso inverso: lo que sí la cierra, también con la oferta retirada. ---

    @Test
    fun `con la oferta retirada, la captura que aparece en revision queda enviada`() =
        runTest(dispatcher) {
            memory.data.value = noted
            val env = open(withdrawn)

            // Con una captura en revisión el servidor vuelve a mandar `proofOptional`, aunque no se pueda confirmar.
            poll(env, info(canUpload = false, attempt = 1, proof = "pending"))

            assertEquals(SendState.Sent, env.state.send)
            assertFalse(env.state.inDoubt)
            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
            finish()
        }

    @Test
    fun `tras retirarse la oferta, el pago confirmado o el pedido terminado cierran la duda del todo`() =
        runTest(dispatcher) {
            val verified = info(verifiedAt = "2026-11-10T15:00:00Z", canUpload = false)
            val ways =
                mapOf<String, TestScope.(Env) -> Unit>(
                    "prepay-info confirmado" to { poll(it, verified) },
                    "prepay-info entregado" to { poll(it, info(status = "delivered", optional = false)) },
                    "prepay-info cancelado" to { poll(it, info(status = "cancelled", optional = false)) },
                    "detalle confirmado" to { it.detail(cooking.copy(paid = true)) },
                    "detalle entregado" to { it.detail(cooking.copy(status = "delivered")) },
                    "detalle cancelado" to { it.detail(cooking.copy(status = "cancelled")) },
                )
            for ((label, close) in ways) {
                memory.data.value = noted
                val env = open(withdrawn)
                assertTrue(label, env.state.proofUncertain)

                close(env)
                runCurrent()

                assertFalse(label, env.state.inDoubt)
                assertEquals(label, emptyList<ProofDoubt>(), memory.data.value.doubts)
                // Y ya no se pregunta más por ella.
                val asked = env.gateway.count("info")
                advanceTimeBy(ORDER_POLL_MILLIS * 3)
                runCurrent()
                assertEquals(label, asked, env.gateway.count("info"))
            }
            finish()
        }

    @Test
    fun `con el registro perdido, abrir el pedido ya terminado o pagado lo deja aclarado`() =
        runTest(dispatcher) {
            val delivered = cooking.copy(status = "delivered")
            for (turn in listOf(cooking.copy(paid = true), awaiting.copy(paid = true), delivered)) {
                memory.data.value = lost
                val env = Env(this, doubts = ProofDoubts(memory))
                runCurrent()

                env.viewModel.onPaymentWait(null, turn)
                runCurrent()

                assertEquals("$turn", ProofRecord.Clear, ProofDoubts(memory).open(PREPAY_ACCOUNT, ORDER_ID))
            }
        }

    @Test
    fun `sin duda, la oferta retirada deja de preguntarse como siempre`() =
        runTest(dispatcher) {
            val env = open(offered)
            poll(env, withdrawn)
            val asked = env.gateway.count("info")

            advanceTimeBy(ORDER_POLL_MILLIS * 3)
            runCurrent()

            assertEquals(asked, env.gateway.count("info"))
            assertFalse(env.state.showsOptionalCard)
            finish()
        }
}
