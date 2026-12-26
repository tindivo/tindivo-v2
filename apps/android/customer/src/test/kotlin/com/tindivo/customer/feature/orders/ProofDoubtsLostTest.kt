package com.tindivo.customer.feature.orders

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import com.tindivo.customer.di.PrepayModule
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import java.io.File
import java.io.IOException
import java.util.UUID

/**
 * C1D-005: el archivo de capturas inciertas ilegible, o de una versión desconocida, es «no se sabe», nunca «ninguna duda».
 * Con el DataStore, el serializador y el manejador de corrupción de la app, sobre su archivo: [PrepayModule] o, para poder
 * cerrar un proceso y abrir otro, la misma función que usa [PrepayModule] ([proofDoubtsStore]).
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
class ProofDoubtsLostTest : PrepayHarness() {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val file = File(context.filesDir, "tindivo_proof_doubts.json")
    private val doubt = ProofDoubt(PREPAY_ACCOUNT, ORDER_ID.toString(), attempt = 0)
    private var process: CoroutineScope? = null

    /** Otro proceso: el DataStore de antes se cierra y se abre uno nuevo sobre el mismo archivo. */
    private fun TestScope.restart(): ProofDoubts {
        process?.cancel()
        runCurrent()
        val scope = CoroutineScope(dispatcher + Job())
        process = scope
        return ProofDoubts(proofDoubtsStore(scope) { file })
    }

    /** Deja en disco una duda de verdad, cierra ese proceso y estropea el archivo con [content]. */
    private suspend fun TestScope.loseTheRecord(content: String) {
        assertTrue(restart().remember(doubt) { true })
        process?.cancel()
        runCurrent()
        assertTrue(file.readText().contains(ORDER_ID.toString()))
        file.writeText(content)
    }

    private fun TestScope.open(
        doubts: ProofDoubts,
        orderId: UUID = ORDER_ID,
        setUp: Env.() -> Unit = {},
    ): Env {
        val env = Env(this, orderId = "$orderId", doubts = doubts).apply(setUp)
        env.viewModel.onPaymentWait(env.paymentWait(remainingSeconds = 600), PaymentTurn("awaiting_payment", 0))
        env.viewModel.load()
        runCurrent()
        return env
    }

    /**
     * Hace fallar las escrituras de verdad: una carpeta en el sitio del temporal de DataStore. Con algo dentro, para que la
     * librería no la quite al limpiar tras el fallo.
     */
    private fun blockWrites(): File =
        File(context.filesDir, "${file.name}.tmp").apply {
            mkdirs()
            File(this, "ocupado").writeText("x")
        }

    /** El servidor manda los datos para pagar y ningún estado los enseñó sin la protección; quedan las salidas. */
    private fun assertProtected(
        label: String,
        env: Env,
    ) {
        assertTrue(label, env.state.info is PrepayInfoState.Ready)
        assertTrue(label, env.state.recordUnknown)
        assertTrue(label, env.seen.none { it.info is PrepayInfoState.Ready && !it.inDoubt })
        assertTrue(label, env.state.showsProofPicker)
        assertTrue(label, env.state.canSayNotPaid)
    }

    @Test
    fun `C1D-005 con el registro de la app, un archivo a medias no se toma por ninguna duda`() =
        runTest(dispatcher) {
            loseTheRecord("""{"version":1,"doubts":[{"accountId":"user-1","or""")

            assertProtected("a medias", open(PrepayModule.provideProofDoubts(context, dispatcher)))
        }

    @Test
    fun `C1D-005 con el registro de la app, una version desconocida no se toma por ninguna duda`() =
        runTest(dispatcher) {
            loseTheRecord("""{"version":2,"doubts":[{"accountId":"user-1","orderId":"$ORDER_ID","attempt":0}]}""")

            assertProtected("versión 2", open(PrepayModule.provideProofDoubts(context, dispatcher)))
        }

    @Test
    fun `C1D-005 sea como sea que se estropee, la proteccion sigue tras reiniciar`() =
        runTest(dispatcher) {
            val contents =
                mapOf(
                    "vacío" to "",
                    "basura" to "\u0000\u0001\u0002",
                    "otro JSON" to "[]",
                    "campo desconocido" to """{"version":1,"doubts":[],"nuevo":true}""",
                )
            for ((label, content) in contents) {
                loseTheRecord(content)

                assertProtected(label, open(restart()))
                assertProtected("$label, otra vez", open(restart()))
            }
        }

    @Test
    fun `C1D-005 si tampoco se puede escribir que se perdio, sigue sin saberse`() =
        runTest(dispatcher) {
            loseTheRecord("{")
            val blocker = blockWrites()

            assertProtected("sin escribir", open(restart()))
            assertEquals("{", file.readText())

            blocker.deleteRecursively()
            assertProtected("ya escribe", open(restart()))
        }

    @Test
    fun `C1D-003 con el disco de verdad sin poder escribir no se confirma nada, y al reabrir no se manda pagar`() =
        runTest(dispatcher) {
            val env = open(restart())
            assertFalse(env.state.inDoubt)
            blockWrites()

            env.viewModel.onPhotoPicked(PHOTO_A)
            env.gateway.confirmResults += ApiResult.Failure(AppError.Network(IOException("sin red")))
            env.viewModel.send()
            runCurrent()
            assertEquals(emptyList<String>(), env.gateway.confirmedPaths)
            assertEquals(SendState.Failed(SendProblem.NotSaved), env.state.send)

            assertProtected("reabierto", open(restart()))
        }

    @Test
    fun `C1D-003 una captura que el disco de verdad no pudo anotar queda anotada cuando vuelve a guardar`() =
        runTest(dispatcher) {
            val env = open(restart())
            val blocker = blockWrites()
            env.viewModel.onPhotoPicked(PHOTO_A)
            env.viewModel.send()
            runCurrent()
            assertEquals(SendState.Failed(SendProblem.NotSaved), env.state.send)

            blocker.deleteRecursively()
            env.viewModel.onForeground()
            runCurrent()
            assertTrue(env.state.recordUnknown)

            assertProtected("reabierto", open(restart()))
        }

    @Test
    fun `con el disco de verdad lleno, decir que no se pago tiene que quedar guardado`() =
        runTest(dispatcher) {
            assertFalse(open(restart()).state.inDoubt)
            val blocker = blockWrites()
            val env = open(restart())
            assertTrue(env.state.recordUnknown)

            env.viewModel.onNotPaidYet()
            runCurrent()
            assertProtected("lleno", env)
            assertTrue(env.state.recordBlocked)

            blocker.deleteRecursively()
            env.viewModel.onNotPaidYet()
            runCurrent()
            assertFalse(env.state.inDoubt)
        }

    @Test
    fun `quien dice que no pago ve como pagar, tambien al reabrir, y los demas pedidos siguen protegidos`() =
        runTest(dispatcher) {
            loseTheRecord("{")
            val env = open(restart())

            env.viewModel.onNotPaidYet()
            runCurrent()
            assertFalse(env.state.inDoubt)

            assertFalse(open(restart()).state.inDoubt)
            assertProtected("otro pedido", open(restart(), orderId = UUID.randomUUID()))
        }

    @Test
    fun `a un pedido que se vio antes de que el negocio lo aceptara no se le pregunta nada`() =
        runTest(dispatcher) {
            // «validando» sin intentos: el negocio llama antes de aceptar.
            for (status in listOf("pending_acceptance", "validando")) {
                loseTheRecord("{")
                val doubts = restart()
                val env = Env(this, doubts = doubts)
                runCurrent()

                env.viewModel.onPaymentWait(null, PaymentTurn(status, 0))
                runCurrent()

                assertFalse(status, open(doubts).state.inDoubt)
                assertFalse(status, open(restart()).state.inDoubt)
            }
        }

    @Test
    fun `el servidor lo aclara sin preguntar - recibida, confirmada o ya sin esperar el pago`() =
        runTest(dispatcher) {
            val answers =
                listOf(
                    prepayInfo(status = "validando", canUploadProof = false),
                    prepayInfo(paymentVerifiedAt = "2026-11-10T15:00:00Z"),
                    prepayInfo(status = "cancelled", canUploadProof = false),
                )
            for (answer in answers) {
                loseTheRecord("{")
                val env = open(restart()) { gateway.infoResult = ApiResult.Success(answer) }
                assertFalse("$answer", env.state.inDoubt)
                assertFalse("$answer", open(restart()).state.inDoubt)
            }
        }

    @Test
    fun `un intento ya rechazado no lo aclara - la captura perdida pudo ser la segunda`() =
        runTest(dispatcher) {
            loseTheRecord("{")
            val rejected = prepayInfo(proofAttempt = 1, paymentProofStatus = "rejected")

            assertProtected("rechazada", open(restart()) { gateway.infoResult = ApiResult.Success(rejected) })
        }

    @Test
    fun `una captura nueva se puede enviar, y si el servidor la rechaza el pedido sigue sin aclararse`() =
        runTest(dispatcher) {
            loseTheRecord("{")
            val refusal = AppError.Known(ApiErrorCode.ValidationError, 422, "No se pudo leer")
            val env = open(restart()) { gateway.confirmResults += ApiResult.Failure(refusal) }
            env.viewModel.onPhotoPicked(PHOTO_A)
            env.viewModel.send()
            runCurrent()
            assertTrue(env.state.recordUnknown)
            assertProtected("rechazada", open(restart()))

            val again = open(restart())
            again.viewModel.onPhotoPicked(PHOTO_A)
            again.viewModel.send()
            runCurrent()
            assertEquals(SendState.Sent, again.state.send)
            assertFalse(open(restart()).state.inDoubt)
        }
}
