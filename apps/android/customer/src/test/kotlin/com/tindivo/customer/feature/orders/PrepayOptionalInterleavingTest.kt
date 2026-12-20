package com.tindivo.customer.feature.orders

import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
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
 * Evidencia para la R3 de Codex (CAX-001 y CAX-002 de `2026-11-27-c4-android-pago`, sobre aa79145c): intercalados que
 * `PrepayOptionalReadOrderTest` no arma. Cada petición a `prepay-info` tiene su propia respuesta, retenida hasta que la
 * prueba la suelta (`parkNextInfo`), y la respuesta vieja llega siempre DESPUÉS de que una más nueva ya se publicó:
 *
 *  1. relectura tras un envío incierto en vuelo + `load()` que publica el pago confirmado;
 *  2. relectura en vuelo + `load()` que publica el pedido terminado (`cancelled`, `delivered`);
 *  3. consulta en vuelo + envío incierto cuya relectura publica el pago confirmado;
 *  4. consulta en vuelo + envío incierto cuya relectura publica el pedido terminado;
 *  5. reintento incierto (dos envíos inciertos seguidos) + confirmación por `load()` mientras se relee el segundo;
 *  6. reintento incierto + una consulta pedida entre los dos envíos que llega tras la confirmación.
 *
 * En todos, tras soltar la vieja y dejar pasar varios intervalos: sin cuenta, monto ni acciones para pagar.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrepayOptionalInterleavingTest : PrepayHarness() {
    private val verified = "2026-11-10T15:30:00Z"

    private fun optional(
        status: String = "preparing",
        paymentVerifiedAt: String? = null,
        canUploadProof: Boolean = true,
    ) = ApiResult.Success(
        prepayInfo(
            status = status,
            proofOptional = true,
            canUploadProof = canUploadProof,
            paymentVerifiedAt = paymentVerifiedAt,
        ),
    )

    private fun TestScope.passTime(polls: Int) {
        advanceTimeBy(ORDER_POLL_MILLIS * polls)
        runCurrent()
    }

    private fun TestScope.loaded(): Env {
        val env = Env(this)
        env.gateway.infoResult = optional()
        env.viewModel.load()
        runCurrent()
        return env
    }

    private suspend fun TestScope.finish(env: Env) {
        env.store.signOutLocally(PREPAY_ACCOUNT)
        runCurrent()
    }

    /** Un envío cuyo resultado no se sabe (corte de red al confirmar): dispara la relectura. */
    private fun TestScope.uncertainSend(env: Env) {
        env.viewModel.onPhotoPicked(PHOTO_A)
        env.gateway.confirmResults += ApiResult.Failure(AppError.Network(IOException()))
        env.viewModel.send()
        runCurrent()
    }

    private fun assertConfirmedWithoutInvitation(env: Env) {
        val details = (env.state.info as PrepayInfoState.Ready).details
        assertTrue(details.paymentConfirmed)
        assertFalse(env.state.showsProofPicker)
        assertFalse(env.state.canSend)
    }

    private fun assertWithdrawn(
        env: Env,
        label: String,
    ) {
        assertEquals(label, PrepayInfoState.NotAwaiting, env.state.info)
        assertFalse(label, env.state.showsOptionalCard)
        assertFalse(label, env.state.showsProofPicker)
        assertFalse(label, env.state.canSend)
    }

    @Test
    fun `1 relectura vieja en vuelo y load publica confirmado - la vieja no restaura la oferta`() =
        runTest {
            val env = loaded()
            val staleReread = env.gateway.parkNextInfoUncancellable()
            uncertainSend(env)
            assertTrue(env.state.reconciling)

            env.gateway.infoResult = optional(paymentVerifiedAt = verified)
            env.viewModel.load()
            runCurrent()
            assertConfirmedWithoutInvitation(env)

            staleReread.complete(optional())
            runCurrent()
            passTime(4)

            assertConfirmedWithoutInvitation(env)
            assertFalse(env.state.reconciling)
            finish(env)
        }

    @Test
    fun `2 relectura vieja en vuelo y load publica terminado - la vieja no reabre la oferta`() =
        runTest {
            for (status in listOf("cancelled", "delivered")) {
                val env = loaded()
                val staleReread = env.gateway.parkNextInfoUncancellable()
                uncertainSend(env)

                env.gateway.infoResult = optional(status = status, canUploadProof = false)
                env.viewModel.load()
                runCurrent()
                assertWithdrawn(env, "$status tras load")

                staleReread.complete(optional())
                runCurrent()
                passTime(4)

                assertWithdrawn(env, "$status tras la vieja")
                finish(env)
            }
        }

    @Test
    fun `3 consulta vieja en vuelo y la relectura de un envio incierto publica confirmado`() =
        runTest {
            val env = loaded()
            val stalePoll = env.gateway.parkNextInfoUncancellable()
            passTime(1)
            assertEquals(2, env.gateway.count("info"))

            env.gateway.infoResult = optional(paymentVerifiedAt = verified)
            uncertainSend(env)
            assertConfirmedWithoutInvitation(env)

            stalePoll.complete(optional())
            runCurrent()
            passTime(4)

            assertConfirmedWithoutInvitation(env)
            finish(env)
        }

    @Test
    fun `4 consulta vieja en vuelo y la relectura de un envio incierto publica terminado`() =
        runTest {
            for (status in listOf("cancelled", "delivered")) {
                val env = loaded()
                val stalePoll = env.gateway.parkNextInfoUncancellable()
                passTime(1)

                env.gateway.infoResult = optional(status = status, canUploadProof = false)
                uncertainSend(env)
                assertWithdrawn(env, "$status tras la relectura")

                stalePoll.complete(optional())
                runCurrent()
                passTime(4)

                assertWithdrawn(env, "$status tras la vieja")
                finish(env)
            }
        }

    @Test
    fun `5 reintento incierto y confirmacion mientras se relee el segundo envio`() =
        runTest {
            val env = loaded()
            // Primer envío incierto: la relectura dice «activo, sin captura» y deja reintentar.
            uncertainSend(env)
            assertFalse(env.state.reconciling)
            assertTrue(env.state.send is SendState.Failed)
            assertTrue(env.state.canSend)

            // Reintento, también incierto; su relectura queda retenida con el pedido activo.
            val staleReread = env.gateway.parkNextInfoUncancellable()
            env.gateway.confirmResults += ApiResult.Failure(AppError.Network(IOException()))
            env.viewModel.send()
            runCurrent()
            assertTrue(env.state.reconciling)

            env.gateway.infoResult = optional(paymentVerifiedAt = verified)
            env.viewModel.load()
            runCurrent()
            assertConfirmedWithoutInvitation(env)

            staleReread.complete(optional())
            runCurrent()
            passTime(4)

            assertConfirmedWithoutInvitation(env)
            finish(env)
        }

    @Test
    fun `6 reintento incierto y una consulta pedida entre los dos envios que llega tras la confirmacion`() =
        runTest {
            val env = loaded()
            uncertainSend(env)
            assertFalse(env.state.reconciling)

            // Entre los dos envíos la consulta pregunta y su respuesta (activo) se retrasa.
            val stalePoll = env.gateway.parkNextInfoUncancellable()
            passTime(1)

            // El reintento es incierto, pero su relectura ya ve el pago confirmado.
            env.gateway.infoResult = optional(paymentVerifiedAt = verified)
            env.gateway.confirmResults += ApiResult.Failure(AppError.Network(IOException()))
            env.viewModel.send()
            runCurrent()
            assertConfirmedWithoutInvitation(env)

            stalePoll.complete(optional())
            runCurrent()
            passTime(4)

            assertConfirmedWithoutInvitation(env)
            finish(env)
        }
}
