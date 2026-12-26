package com.tindivo.customer.feature.deleteaccount

import com.tindivo.customer.session.AccountAnswer
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

/**
 * C3-R1-2 (B1): la cuenta sí se borró pero su 204 se perdió. Lo único que lo prueba es que Auth conteste que ya no existe;
 * cualquier otra respuesta, o ninguna, deja la duda y no toca nada.
 */
@OptIn(ExperimentalCoroutinesApi::class)
internal class DeletionDoubtResolvedTest : DeleteAccountHarness() {
    private fun assertCleaned() {
        assertEquals(setOf(B), ledgerStore.ledger.attempts.keys)
        assertEquals(setOf(B), courierStore.ledger.attempts.keys)
        assertEquals(emptyList<PendingCleanup>(), journal.entries)
        assertEquals(emptyMap<String, Boolean>(), intents.entries)
    }

    private fun assertInDoubt() {
        assertEquals(setOf(A, B), ledgerStore.ledger.attempts.keys)
        assertEquals(mapOf(A to false), intents.entries)
    }

    /** Se pierde la primera respuesta y, al repetir, el servidor ya no la reconoce: 401 y sesión cerrada. */
    private fun TestScope.loseTheAnswerAndGet401(cleanup: DeletedAccountCleanup = cleanup()): DeleteAccountViewModel {
        val vm = viewModel(cleanup = cleanup)
        confirmAndDelete(vm)
        answer(offline)
        assertInDoubt()
        confirmAndDelete(vm)
        answer(unauthorized)
        assertEquals(SessionState.SignedOut, session.state.value)
        return vm
    }

    private fun TestScope.wait(millis: Long) {
        advanceTimeBy(millis)
        runCurrent()
    }

    @Test
    fun `respuesta perdida, al repetir 401, y la persona vuelve con otra cuenta - se limpia`() =
        runTest {
            val vm = viewModel()
            confirmAndDelete(vm)
            answer(offline)
            confirmAndDelete(vm)
            session.accountAnswers[A] = AccountAnswer.Gone
            answer(unauthorized)
            session.switchTo("cuenta-nueva-de-la-misma-persona")
            cleanup(session).start()
            wait(TWO_HOURS_MILLIS)

            assertCleaned()
        }

    @Test
    fun `si Auth no prueba el borrado la duda queda y no se le insiste`() =
        runTest {
            session.accountAnswers[A] = AccountAnswer.NotProven
            loseTheAnswerAndGet401(cleanup().also { it.start() })
            val asked = session.asked.size

            wait(TWO_HOURS_MILLIS)

            assertInDoubt()
            assertEquals(asked, session.asked.size)
        }

    @Test
    fun `sin red al preguntar se vuelve a intentar con la sesion ya cerrada, y al contestar se limpia`() =
        runTest {
            session.accountAnswers[A] = AccountAnswer.NoAnswer
            loseTheAnswerAndGet401()
            wait(MINUTE_MILLIS)
            assertInDoubt()

            session.accountAnswers[A] = AccountAnswer.Gone
            wait(HALF_HOUR_MILLIS)

            assertCleaned()
        }

    @Test
    fun `con el token vencido ya no se pregunta, y la duda queda`() =
        runTest {
            session.accountAnswers[A] = AccountAnswer.NoAnswer
            loseTheAnswerAndGet401()

            session.tokenExpired = true
            session.accountAnswers[A] = AccountAnswer.Gone
            val asked = session.asked.size
            wait(TWO_HOURS_MILLIS)

            assertInDoubt()
            assertEquals(asked, session.asked.size)
        }

    @Test
    fun `al reabrir con la duda y la sesion todavia ahi se pregunta, se cierra y se limpia`() =
        runTest {
            intents.open(A)
            session.accountAnswers[A] = AccountAnswer.Gone

            cleanup(session).start()
            runCurrent()

            assertCleaned()
            assertEquals(SessionState.SignedOut, session.state.value)
        }

    @Test
    fun `al volver a primer plano con una duda se pregunta otra vez`() =
        runTest {
            val running = cleanup()
            running.start()
            val vm = viewModel(cleanup = running)
            confirmAndDelete(vm)
            answer(offline)
            assertInDoubt()

            session.accountAnswers[A] = AccountAnswer.Gone
            running.onForeground()
            runCurrent()

            assertCleaned()
        }

    @Test
    fun `cerrar sesion con una duda tambien pregunta, y sin duda no pregunta nada`() =
        runTest {
            val running = cleanup()
            running.start()
            session.signOut()
            runCurrent()
            assertEquals(emptyList<String>(), session.asked)

            session.switchTo(A)
            val vm = viewModel(cleanup = running)
            confirmAndDelete(vm)
            answer(offline)
            session.accountAnswers[A] = AccountAnswer.Gone
            session.signOut()
            runCurrent()

            assertCleaned()
        }

    @Test
    fun `probado el borrado, la bolsa sin dueno no se toca - puede ser de un invitado`() =
        runTest {
            session.accountAnswers[A] = AccountAnswer.NoAnswer
            loseTheAnswerAndGet401()
            fillCart()

            session.accountAnswers[A] = AccountAnswer.Gone
            wait(HALF_HOUR_MILLIS)

            assertCleaned()
            assertNotNull(cart())
        }

    private companion object {
        const val MINUTE_MILLIS = 60_000L
        const val HALF_HOUR_MILLIS = 1_801_000L
        const val TWO_HOURS_MILLIS = 7_200_000L
    }
}
