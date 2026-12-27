package com.tindivo.customer.feature.orders

import androidx.datastore.core.DataStore
import androidx.lifecycle.SavedStateHandle
import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.customer.feature.deleteaccount.FlakyDataStore
import com.tindivo.customer.push.MemoryDataStore
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/**
 * C1D-003, los caminos que quedaban para volver a mandar pagar con una captura en el aire: el disco que falla y vuelve, dos
 * pantallas del mismo pedido, lecturas atrasadas y el «no» del servidor a otra captura. [open] es abrir el pedido en un
 * proceso nuevo; con el mismo [ProofDoubts], otra pantalla de la misma app; con el mismo `saved`, un proceso que Android
 * mató y recreó.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayDoubtPathsTest : PrepayHarness() {
    private val memory = MemoryDataStore(ProofDoubtsSnapshot())
    private val disk = FlakyDataStore(memory)
    private val doubt = proofDoubt(attempt = 0)
    private val awaiting = PaymentTurn("awaiting_payment", 0)
    private val firstRejected = ApiResult.Success(prepayInfo(proofAttempt = 1, paymentProofStatus = "rejected"))

    private fun <T> offline(): ApiResult<T> = ApiResult.Failure(AppError.Network(IOException("sin red")))

    private fun refusal(
        status: Int,
        code: ApiErrorCode = ApiErrorCode.ValidationError,
    ) = ApiResult.Failure(AppError.Known(code, status, "no"))

    private fun TestScope.open(
        doubts: ProofDoubts = ProofDoubts(disk),
        saved: SavedStateHandle = SavedStateHandle(mapOf("id" to ORDER_ID.toString())),
        account: String = PREPAY_ACCOUNT,
        setUp: Env.() -> Unit = {},
    ): Env {
        val env = Env(this, session = SessionState.SignedIn(account), doubts = doubts, saved = saved).apply(setUp)
        env.detail(awaiting)
        env.viewModel.load()
        runCurrent()
        return env
    }

    private fun Env.detail(turn: PaymentTurn) = viewModel.onPaymentWait(paymentWait(remainingSeconds = 600), turn)

    /** Lo que Android le devuelve a la pantalla cuando recrea un proceso que mató. */
    private fun Env.savedState() = SavedStateHandle(saved.keys().associateWith { saved.get<Any?>(it) })

    private fun TestScope.send(
        env: Env,
        answer: ApiResult<Unit>,
        photo: String = PHOTO_A,
    ) {
        env.viewModel.onPhotoPicked(photo)
        env.gateway.confirmResults += answer
        env.viewModel.send()
        runCurrent()
    }

    /** El disco falla justo al anotar la captura. */
    private fun TestScope.notSaved(doubts: ProofDoubts = ProofDoubts(disk)): Env {
        val env = open(doubts)
        disk.failWrites = true
        send(env, offline())
        assertEquals(SendState.Failed(SendProblem.NotSaved), env.state.send)
        assertEquals(emptyList<String>(), env.gateway.confirmedPaths)
        return env
    }

    private val Env.payable: Boolean
        get() = state.info is PrepayInfoState.Ready && !state.inDoubt

    private fun assertNotPayable(
        env: Env,
        label: String = "",
    ) = assertFalse("$label manda pagar: ${env.state} ${memory.data.value}", env.payable)

    // --- Una captura que el celular no pudo anotar ---

    @Test
    fun `A1 tras no poder anotar la captura, girar con el disco ya sano no vuelve a mandar pagar`() =
        runTest(dispatcher) {
            val env = notSaved()
            disk.failWrites = false

            env.viewModel.load()
            runCurrent()

            assertNotPayable(env)
        }

    @Test
    fun `A1 tras no poder anotar la captura, recrear el proceso con el disco ya sano no vuelve a mandar pagar`() =
        runTest(dispatcher) {
            val env = notSaved()
            disk.failWrites = false

            val reopened = open(saved = env.savedState())

            assertNotPayable(reopened)
            assertTrue(reopened.seen.none { it.info is PrepayInfoState.Ready && !it.inDoubt })
            // Y ya consta en disco: sobrevive también a quitar la app de recientes.
            assertNotPayable(open(), "sin el estado guardado")
        }

    @Test
    fun `A1 en cuanto el disco vuelve se guarda, y quitar la app de recientes no lo olvida`() =
        runTest(dispatcher) {
            val env = notSaved()
            disk.failWrites = false

            env.detail(awaiting)
            runCurrent()
            assertNotPayable(env)

            assertNotPayable(open(), "app quitada de recientes")
        }

    @Test
    fun `A1 salir y volver a entrar al pedido con la app abierta tampoco lo olvida`() =
        runTest(dispatcher) {
            val doubts = ProofDoubts(disk)
            notSaved(doubts)
            disk.failWrites = false

            val again = open(doubts)

            assertNotPayable(again)
            assertTrue(again.state.canSayNotPaid)
        }

    @Test
    fun `A1 la captura sin anotar de una cuenta no cuenta para otra`() =
        runTest(dispatcher) {
            val env = notSaved()
            disk.failWrites = false

            assertTrue(open(saved = env.savedState(), account = "otra").payable)
        }

    @Test
    fun `A1 si la sesion se cierra mientras la marca pasa al disco, la marca no se pierde`() =
        runTest(dispatcher) {
            val doubts = ProofDoubts(disk)
            disk.failWrites = true
            assertTrue(runCatching { doubts.remember(doubt) { true } }.exceptionOrNull() is IOException)
            disk.failWrites = false

            doubts.open(PREPAY_ACCOUNT, ORDER_ID) { false }

            assertEquals(emptyList<UnsavedOrder>(), memory.data.value.unsaved)
            assertEquals(ProofRecord.Tried, doubts.open(PREPAY_ACCOUNT, ORDER_ID) { true })
        }

    @Test
    fun `A1 tampoco se pierde la marca guardada en la pantalla`() =
        runTest(dispatcher) {
            val saved = SavedStateHandle()

            // Cada `ProofDoubts` nuevo es otro proceso: de antes solo queda lo que guardó la pantalla.
            fun record() = OrderProofRecord(ProofDoubts(disk), saved)
            disk.failWrites = true
            assertFalse(record().remember(doubt) { true })
            disk.failWrites = false

            record().open(PREPAY_ACCOUNT, ORDER_ID) { false }

            assertEquals(ProofRecord.Tried, record().open(PREPAY_ACCOUNT, ORDER_ID) { true })
        }

    @Test
    fun `A1 la quitan el servidor, un envio anotado o decir que no se pago`() =
        runTest(dispatcher) {
            val paid = ApiResult.Success(prepayInfo(paymentVerifiedAt = "2026-11-10T15:00:00Z"))
            val ways =
                mapOf<String, (Env) -> Unit>(
                    "servidor" to {
                        it.gateway.infoResult = paid
                        it.viewModel.load()
                    },
                    "envío" to { send(it, ApiResult.Success(Unit)) },
                    "no pagué" to { it.viewModel.onNotPaidYet() },
                )
            for ((label, clear) in ways) {
                val first = notSaved()
                disk.failWrites = false
                val env = open(saved = first.savedState())
                assertNotPayable(env, label)

                clear(env)
                runCurrent()

                assertFalse(label, env.state.inDoubt)
                assertEquals(label, emptyList<UnsavedOrder>(), memory.data.value.unsaved)
                assertFalse(label, open(saved = env.savedState()).state.inDoubt)
            }
        }

    @Test
    fun `recien intentado enviar, Todavia no pague solo ensena como pagar si el celular lo guarda`() =
        runTest(dispatcher) {
            val env = notSaved()
            assertTrue(env.state.canSayNotPaid)
            env.viewModel.onNotPaidYet()
            runCurrent()
            assertNotPayable(env)
            assertTrue(env.state.recordBlocked)
            // La captura sigue ahí para reintentar.
            assertTrue(env.state.canSend)

            disk.failWrites = false
            env.viewModel.onNotPaidYet()
            runCurrent()
            assertTrue(env.payable)
        }

    @Test
    fun `M1 con el celular lleno, decir que no se pago no ensena a quien pagar hasta que se pueda guardar`() =
        runTest(dispatcher) {
            disk.failWrites = true
            val env = open()
            env.viewModel.onNotPaidYet()
            runCurrent()
            assertNotPayable(env)
            assertTrue(env.state.recordBlocked)
            assertTrue(env.state.canSayNotPaid)

            // Liberó espacio y lo dice otra vez.
            disk.failWrites = false
            env.viewModel.onNotPaidYet()
            runCurrent()
            assertTrue(env.payable)
            assertFalse(env.state.recordBlocked)
        }

    @Test
    fun `M2 un tropiezo pasajero del disco al abrir se recupera solo, sin volver a cargar`() =
        runTest(dispatcher) {
            val retries =
                mapOf<String, (Env) -> Unit>(
                    "al volver a la pantalla" to { it.viewModel.onForeground() },
                    "con otra lectura del detalle" to { it.detail(awaiting) },
                )
            for ((label, retry) in retries) {
                disk.failNextWrites = 2
                val env = open()
                assertTrue(label, env.state.recordUnknown)

                retry(env)
                runCurrent()

                assertTrue(label, env.payable)
                assertEquals(label, 1, env.gateway.count("info"))
            }
        }

    @Test
    fun `M2 en el pago opcional se recupera con el sondeo`() =
        runTest(dispatcher) {
            disk.failNextWrites = 2
            val optional = ApiResult.Success(prepayInfo(status = "preparing", proofOptional = true))
            val env = open { gateway.infoResult = optional }
            assertTrue(env.state.recordUnknown)

            advanceTimeBy(ORDER_POLL_MILLIS + 1)
            runCurrent()

            assertTrue(env.payable)
        }

    @Test
    fun `M2 si el disco vuelve con una duda que el servidor ya contesto, no se queda tapado`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
            disk.failNextWrites = 2
            val env = open { gateway.infoResult = firstRejected }
            assertTrue(env.state.recordUnknown)

            env.viewModel.onForeground()
            runCurrent()

            assertTrue(env.payable)
            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
        }

    // --- Lecturas atrasadas ---

    @Test
    fun `A2 el detalle atrasado con el rechazo de la primera no aclara la segunda captura`() =
        runTest(dispatcher) {
            // `prepay-info` ya sabe del rechazo; el detalle todavía no.
            val late = listOf(awaiting.copy(proofAttempts = 1), PaymentTurn("validando", 1))
            for (turn in late) {
                memory.data.value = ProofDoubtsSnapshot()
                val env = open { gateway.infoResult = firstRejected }
                send(env, offline())
                assertEquals(listOf(doubt.copy(attempt = 1)), memory.data.value.doubts)

                env.detail(turn)
                runCurrent()
                assertTrue("$turn", env.state.proofUncertain)
                env.viewModel.load()
                runCurrent()

                assertNotPayable(env, "$turn")
                assertEquals(listOf(doubt.copy(attempt = 1)), memory.data.value.doubts)
            }
        }

    @Test
    fun `A2 el rechazo de la segunda si la aclara`() =
        runTest(dispatcher) {
            val env = open { gateway.infoResult = firstRejected }
            env.gateway.slotResults += ApiResult.Success(prepaySlot(prepayPath(2)))
            send(env, offline())

            env.gateway.infoResult = ApiResult.Success(prepayInfo(proofAttempt = 2, paymentProofStatus = "rejected"))
            env.detail(awaiting.copy(proofAttempts = 2))
            runCurrent()

            assertFalse(env.state.proofUncertain)
            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
        }

    @Test
    fun `A2 sin saber si hubo una captura, que suba el intento no lo aclara`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(lost = true)
            val env = open()
            assertTrue(env.state.recordUnknown)

            env.detail(awaiting.copy(proofAttempts = 1))
            runCurrent()

            assertNotPayable(env)
            assertNotPayable(open(), "al reabrir")
        }

    @Test
    fun `el rechazo atrasado de la primera no para el envio de la segunda ni pide pagar otra vez`() =
        runTest(dispatcher) {
            val env = open { gateway.infoResult = firstRejected }
            env.gates.hold("upload")
            send(env, offline())

            env.detail(awaiting.copy(proofAttempts = 1))
            env.gates.release("upload")
            runCurrent()

            assertEquals(1, env.gateway.confirmedPaths.size)
            assertTrue(env.state.proofUncertain)
        }

    @Test
    fun `un envio parado por un rechazo cuando ya se habia anotado no deja una duda falsa`() =
        runTest(dispatcher) {
            var afterWrite: () -> Unit = {}
            val hooked =
                object : DataStore<ProofDoubtsSnapshot> by disk {
                    override suspend fun updateData(
                        transform: suspend (t: ProofDoubtsSnapshot) -> ProofDoubtsSnapshot,
                    ) = disk.updateData(transform).also { afterWrite() }
                }
            val env = open(ProofDoubts(hooked))
            env.gateway.infoResult = firstRejected
            env.gateway.slotResults += ApiResult.Success(prepaySlot(prepayPath(2)))
            // El rechazo de la primera llega entre la nota y la confirmación de la segunda.
            afterWrite = {
                val noted = memory.data.value.doubts
                if (noted.isNotEmpty()) {
                    afterWrite = {}
                    assertEquals(listOf(proofDoubt(attempt = 1)), noted)
                    env.detail(awaiting.copy(proofAttempts = 1))
                }
            }
            env.viewModel.onPhotoPicked(PHOTO_A)
            env.viewModel.send()
            runCurrent()

            assertEquals(emptyList<String>(), env.gateway.confirmedPaths)
            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
            assertFalse(env.state.proofUncertain)
            // Se quiso mandar y no llegó: lo que rechazaron era otra.
            assertNotPayable(env)
            assertTrue(env.state.canSayNotPaid)
        }

    @Test
    fun `una lectura vieja del registro que llega despues de otra mas nueva no se aplica`() =
        runTest(dispatcher) {
            val gate = CompletableDeferred<Unit>()
            var parked = false
            val slow =
                object : DataStore<ProofDoubtsSnapshot> by disk {
                    override suspend fun updateData(
                        transform: suspend (t: ProofDoubtsSnapshot) -> ProofDoubtsSnapshot,
                    ): ProofDoubtsSnapshot {
                        val read = disk.updateData(transform)
                        if (!parked) {
                            parked = true
                            // Llega aunque quien la pidió ya esté cancelado.
                            withContext(NonCancellable) { gate.await() }
                        }
                        return read
                    }
                }
            val env = open(ProofDoubts(slow))
            assertTrue(env.state.recordPending)
            memory.data.value = ProofDoubtsSnapshot(lost = true)
            env.viewModel.load()
            runCurrent()
            assertTrue(env.state.recordUnknown)

            gate.complete(Unit)
            runCurrent()

            assertNotPayable(env)
        }

    @Test
    fun `A3 el rechazo de la primera captura no aclara la segunda, que quedo en el aire`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
            val env = open()
            assertTrue(env.state.proofUncertain)
            // La primera llegó tarde y la rechazaron: el servidor ya da la ruta del segundo intento.
            env.gateway.infoResult = firstRejected
            env.gateway.slotResults += ApiResult.Success(prepaySlot(prepayPath(2)))
            send(env, offline(), PHOTO_B)

            assertEquals(listOf(prepayPath(2)), env.gateway.confirmedPaths)
            assertNotPayable(env)
            assertNotPayable(open { gateway.infoResult = firstRejected }, "al reabrir")
        }

    @Test
    fun `A3 la ruta que arma el servidor dice cuantos intentos habia`() {
        val attempts =
            mapOf(
                "$PREPAY_ACCOUNT/$ORDER_ID/attempt-1-1765400000000.jpg" to 0,
                "$PREPAY_ACCOUNT/$ORDER_ID/attempt-2-1765400000000.jpg" to 1,
                "$PREPAY_ACCOUNT/$ORDER_ID/otra-cosa.jpg" to 0,
            )
        for ((path, before) in attempts) assertEquals(path, before, attemptsBefore(path))
    }

    @Test
    fun `A3 si al segundo envio le dicen que no, el rechazo de la primera aclara solo la primera`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
            val env = open()
            env.gateway.infoResult = firstRejected
            env.gateway.slotResults += ApiResult.Success(prepaySlot(prepayPath(2)))
            send(env, refusal(422), PHOTO_B)

            assertFalse(env.state.proofUncertain)
            assertEquals(emptyList<ProofDoubt>(), memory.data.value.doubts)
            assertNotPayable(env)
            assertTrue(env.state.canSayNotPaid)
        }

    // --- El «no» del servidor a otra captura ---

    @Test
    fun `A4 un no del servidor no borra una duda anterior que no se habia podido leer`() =
        runTest(dispatcher) {
            val answers =
                listOf(
                    refusal(422),
                    refusal(429),
                    refusal(403, ApiErrorCode.Forbidden),
                    refusal(409, ApiErrorCode.InvalidStateTransition),
                )
            for (answer in answers) {
                memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
                disk.failNextWrites = 2
                val env = open()
                assertTrue("$answer", env.state.recordUnknown)

                send(env, answer, PHOTO_B)

                assertEquals("$answer", 1, env.gateway.confirmedPaths.size)
                assertEquals("$answer", listOf(doubt), memory.data.value.doubts)
                assertNotPayable(env, "$answer")
                env.viewModel.load()
                runCurrent()
                assertTrue("$answer", env.state.proofUncertain)
                assertNotPayable(open(), "$answer, al reabrir")
            }
        }

    // --- Dos pantallas del mismo pedido ---

    @Test
    fun `A5 volver a otra pantalla del mismo pedido lee la captura que dejo en duda la de encima`() =
        runTest(dispatcher) {
            val doubts = ProofDoubts(disk)
            val below = open(doubts)
            val above = open(doubts)
            send(above, offline())
            assertEquals(listOf(doubt), memory.data.value.doubts)

            below.viewModel.load()
            runCurrent()

            assertNotPayable(below)
        }

    @Test
    fun `A5 un no del servidor a una pantalla no borra la duda de la otra, ni con los envios cruzados`() =
        runTest(dispatcher) {
            for (crossed in listOf(false, true)) {
                memory.data.value = ProofDoubtsSnapshot()
                val doubts = ProofDoubts(disk)
                val refused = open(doubts)
                val lost = open(doubts)
                if (crossed) refused.gates.hold("confirm") else send(lost, offline())
                send(refused, refusal(422), PHOTO_B)
                if (crossed) {
                    send(lost, offline())
                    refused.gates.release("confirm")
                    runCurrent()
                }

                assertEquals("cruzados=$crossed", listOf(doubt), memory.data.value.doubts)
                assertNotPayable(refused, "cruzados=$crossed")
            }
        }

    @Test
    fun `A5 una pantalla ya abierta se entera de la captura que otra manda despues`() =
        runTest(dispatcher) {
            val doubts = ProofDoubts(disk)
            val other = open(doubts)
            val visible = open(doubts)
            send(other, offline())

            visible.detail(awaiting)
            runCurrent()

            assertNotPayable(visible)
        }

    @Test
    fun `A5 una pantalla ya abierta se entera de que otra no pudo anotar la suya`() =
        runTest(dispatcher) {
            val doubts = ProofDoubts(disk)
            val visible = open(doubts)
            notSaved(doubts)
            disk.failWrites = false

            visible.viewModel.onForeground()
            runCurrent()

            assertNotPayable(visible)
        }

    @Test
    fun `A5 aclarar la primera captura en una pantalla no borra la segunda, que otra dejo en duda`() =
        runTest(dispatcher) {
            val second = doubt.copy(attempt = 1)
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt, second))

            ProofDoubts(disk).settle(PREPAY_ACCOUNT, ORDER_ID, seen = 1) { true }

            assertEquals(listOf(second), memory.data.value.doubts)
            assertEquals(ProofRecord.InDoubt(second), ProofDoubts(disk).open(PREPAY_ACCOUNT, ORDER_ID))
        }

    // --- Una captura enviada ---

    @Test
    fun `M4 una captura enviada sigue enviada si al recargar no se puede leer prepay-info`() =
        runTest(dispatcher) {
            val env = open()
            send(env, ApiResult.Success(Unit))
            env.gateway.infoResult = offline()

            env.viewModel.load()
            runCurrent()
            assertEquals(SendState.Sent, env.state.send)

            // El detalle atrasado, que todavía espera la captura, tampoco la olvida.
            env.detail(awaiting)
            runCurrent()
            assertEquals(SendState.Sent, env.state.send)
        }

    @Test
    fun `M4 una captura enviada se olvida cuando una lectura dice que la rechazaron`() =
        runTest(dispatcher) {
            val ways =
                mapOf<String, (Env) -> Unit>(
                    "prepay-info" to {
                        it.gateway.infoResult = firstRejected
                        it.viewModel.load()
                    },
                    "detalle" to { it.detail(awaiting.copy(proofAttempts = 1)) },
                )
            for ((label, reject) in ways) {
                val env = open()
                send(env, ApiResult.Success(Unit))

                reject(env)
                runCurrent()

                assertEquals(label, SendState.Idle, env.state.send)
                assertEquals(label, null, env.state.photo)
            }
        }

    @Test
    fun `M4 la captura que ya estaba en revision se olvida si el detalle dice que la rechazaron`() =
        runTest(dispatcher) {
            memory.data.value = ProofDoubtsSnapshot(doubts = listOf(doubt))
            val inReview = prepayInfo(status = "validando", canUploadProof = false, proofAttempt = 1)
            val env = open { gateway.infoResult = ApiResult.Success(inReview) }
            assertEquals(SendState.Sent, env.state.send)

            env.detail(PaymentTurn("validando", 1))
            assertEquals(SendState.Sent, env.state.send)
            env.detail(awaiting.copy(proofAttempts = 1))
            runCurrent()

            assertEquals(SendState.Idle, env.state.send)
        }
}
