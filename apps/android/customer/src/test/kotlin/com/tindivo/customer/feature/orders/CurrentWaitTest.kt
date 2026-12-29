package com.tindivo.customer.feature.orders

import com.tindivo.core.network.generated.model.GetCustomerOrder200ResponseDataCurrentWait
import com.tindivo.customer.R
import com.tindivo.customer.feature.PayMethod
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** El plazo que corre sobre el pedido (`currentWait`): el reloj, el mapeo y los textos (CA-T2-1 a CA-T2-3). */
class CurrentWaitTest {
    private val anchor = 5_000_000_000L

    private fun wait(
        kind: WaitKind = WaitKind.Acceptance,
        total: Int = 8,
        remaining: Long = 480,
    ) = CurrentWait(kind, total, remaining, anchor)

    private fun nanosAfter(seconds: Long) = anchor + seconds * 1_000_000_000L

    private fun serverWait(
        kind: String = "validation",
        total: Int = 8,
        remaining: Int = 480,
    ) = GetCustomerOrder200ResponseDataCurrentWait(
        kind = kind,
        startedAt = "2026-12-08T22:59:14Z",
        deadlineAt = "2026-12-08T23:07:14Z",
        totalMinutes = total,
        remainingSeconds = remaining,
    )

    @Test
    fun `CA-T2-2 con 480 s y 100 s del reloj monotono quedan 6 20 sin mirar la hora del aparato`() {
        val clock = waitClockOf(wait(remaining = 480), nanosAfter(100))

        assertEquals(AcceptanceClock.Running(secondsLeft = 380, urgent = false), clock)
        assertEquals("6:20", clockLabel((clock as AcceptanceClock.Running).secondsLeft))
    }

    @Test
    fun `el ultimo tercio es rojo con tope de tres minutos y al vencer dice confirmando`() {
        // Plazo de 8 min: el tercio son 160 s, y el tope de 3 min no lo recorta.
        assertEquals(
            AcceptanceClock.Running(secondsLeft = 161, urgent = false),
            waitClockOf(wait(remaining = 480), nanosAfter(319)),
        )
        assertEquals(
            AcceptanceClock.Running(secondsLeft = 160, urgent = true),
            waitClockOf(wait(remaining = 480), nanosAfter(320)),
        )
        // Plazo de 15 min: un tercio serían 5 min, el tope lo deja en 3.
        assertEquals(
            AcceptanceClock.Running(secondsLeft = 181, urgent = false),
            waitClockOf(wait(total = 15, remaining = 900), nanosAfter(719)),
        )
        assertEquals(
            AcceptanceClock.Running(secondsLeft = 180, urgent = true),
            waitClockOf(wait(total = 15, remaining = 900), nanosAfter(720)),
        )
        assertEquals(AcceptanceClock.Overdue, waitClockOf(wait(remaining = 480), nanosAfter(480)))
        assertEquals(AcceptanceClock.Overdue, waitClockOf(wait(remaining = 0), anchor))
    }

    @Test
    fun `un reloj monotono que retrocede no estira el plazo`() {
        assertEquals(
            AcceptanceClock.Running(secondsLeft = 480, urgent = false),
            waitClockOf(wait(remaining = 480), anchor - 1_000_000_000L),
        )
    }

    @Test
    fun `CA-T2-1 un pedido validando con plazo de validacion se mapea y se muestra`() {
        val ui =
            detail(status = "validando", paymentIntent = "pending_yape")
                .copy(currentWait = serverWait(kind = "validation"))
                .toDetailUi(anchorNanos = anchor)

        assertEquals(CurrentWait(WaitKind.Validation, 8, 480, anchor), ui?.currentWait)
        assertTrue(ui?.currentWait.showsBlock())
    }

    @Test
    fun `los cuatro tipos del servidor se mapean y uno nuevo se ignora`() {
        fun kindOf(
            kind: String,
            total: Int = 8,
            remaining: Int = 480,
        ) = detail(status = "validando")
            .copy(currentWait = serverWait(kind, total, remaining))
            .toDetailUi(anchorNanos = anchor)
            ?.currentWait
            ?.kind

        assertEquals(WaitKind.Validation, kindOf("validation"))
        assertEquals(WaitKind.Acceptance, kindOf("acceptance"))
        assertEquals(WaitKind.Payment, kindOf("payment"))
        assertEquals(WaitKind.ProofReview, kindOf("proof_review"))
        assertNull(kindOf("algo_nuevo"))
    }

    @Test
    fun `un plazo que el servidor ya da por vencido se conserva como vencido, nunca se descarta`() {
        fun waitOf(
            total: Int,
            remaining: Int,
        ) = detail(status = "pending_acceptance")
            .copy(currentWait = serverWait("acceptance", total, remaining))
            .toDetailUi(anchorNanos = anchor)
            ?.currentWait

        // El cron ya aplica el plazo: `totalMinutes` 0 o negativo y `remainingSeconds` 0.
        assertEquals(CurrentWait(WaitKind.Acceptance, 0, 0, anchor), waitOf(total = 0, remaining = 0))
        assertEquals(CurrentWait(WaitKind.Acceptance, -1, 0, anchor), waitOf(total = -1, remaining = 0))
        assertEquals(CurrentWait(WaitKind.Acceptance, 8, 0, anchor), waitOf(total = 8, remaining = 0))
        // Con 0 min o menos no hay tiempo, diga lo que diga `remainingSeconds`; y nunca uno negativo.
        assertEquals(CurrentWait(WaitKind.Acceptance, 0, 0, anchor), waitOf(total = 0, remaining = 120))
        assertEquals(CurrentWait(WaitKind.Acceptance, 8, 0, anchor), waitOf(total = 8, remaining = -1))
        for (wait in listOf(waitOf(0, 0), waitOf(-1, 0), waitOf(8, 0), waitOf(0, 120))) {
            assertEquals(AcceptanceClock.Overdue, waitClockOf(requireNotNull(wait), anchor))
        }
    }

    @Test
    fun `sin currentWait no hay plazo, ni en pending_acceptance con la hora de aceptacion`() {
        val ui = detail(status = "pending_acceptance").copy(pendingAcceptanceAt = "2026-12-08T23:00:00Z").toDetailUi()

        assertNull(requireNotNull(ui).currentWait)
        assertFalse(ui.currentWait.showsBlock())
        assertNull(requireNotNull(detail(status = "validando").toDetailUi()).currentWait)
    }

    @Test
    fun `solo el plazo de pago deja la pildora y la tarjeta de hoy`() {
        val payment =
            detail(
                status = "awaiting_payment",
                paymentIntent = "prepaid",
            ).copy(currentWait = serverWait("payment"))
        val ui = requireNotNull(payment.toDetailUi(anchorNanos = anchor))

        assertEquals(WaitKind.Payment, ui.currentWait?.kind)
        assertFalse(ui.currentWait.showsBlock())
        assertTrue(CurrentWait(WaitKind.ProofReview, 10, 600, anchor).showsBlock())
    }

    @Test
    fun `CA-T2-3 No pagas nada solo sale cuando nada se cobro y nunca en un prepago`() {
        fun notes(
            kind: WaitKind,
            prepaid: Boolean,
            proofSent: Boolean = false,
        ) = waitCopyOf(kind, prepaid, proofSent).note?.let(::textOf).orEmpty()

        for (kind in listOf(WaitKind.Validation, WaitKind.Acceptance, WaitKind.ProofReview)) {
            for (proof in listOf(false, true)) {
                assertFalse(
                    kind.name,
                    notes(kind, prepaid = true, proofSent = proof).contains("no pagas nada"),
                )
            }
        }
        assertTrue(notes(WaitKind.Validation, prepaid = false).contains("no pagas nada"))
        assertTrue(notes(WaitKind.Acceptance, prepaid = false).contains("no pagas nada"))
    }

    @Test
    fun `los textos de la tabla de Fable, tal cual`() {
        val validation = waitCopyOf(WaitKind.Validation, prepaid = false, proofSent = false)
        assertEquals("El restaurante está revisando tu pedido", textOf(validation.title))
        assertEquals(
            "Si no responde a tiempo, el pedido se cancela solo y no pagas nada.",
            validation.note?.let(::textOf),
        )
        val accept = waitCopyOf(WaitKind.Acceptance, prepaid = false, proofSent = false)
        assertEquals("Esperando que el restaurante acepte", textOf(accept.title))
        assertEquals(
            "Si no responde a tiempo, el pedido se cancela solo y no pagas nada.",
            accept.note?.let(::textOf),
        )
        val acceptPrepaid = waitCopyOf(WaitKind.Acceptance, prepaid = true, proofSent = false)
        assertEquals(
            "Todavía no pagues: el número te aparece aquí cuando acepte.",
            acceptPrepaid.note?.let(::textOf),
        )
        val proof = waitCopyOf(WaitKind.ProofReview, prepaid = true, proofSent = true)
        assertEquals("El restaurante está revisando tu pago", textOf(proof.title))
        assertEquals(
            "Si necesitas ayuda, escríbenos por «Ayuda con este pedido».",
            proof.note?.let(::textOf),
        )
        assertEquals("de %1\$d min", textOf(R.string.order_wait_total))
        assertEquals("Quedan %1\$s", textOf(R.string.order_wait_left))
        assertEquals("Confirmando…", textOf(R.string.order_wait_confirming))
    }

    @Test
    fun `un prepago en validando sin comprobante revisa el pedido, no el pago, y sin no pagas nada`() {
        val noProof = waitCopyOf(WaitKind.ProofReview, prepaid = true, proofSent = false)

        assertEquals("El restaurante está revisando tu pedido", textOf(noProof.title))
        assertNull(noProof.note)
        // Con comprobante enviado, sí es «tu pago».
        assertEquals(
            "El restaurante está revisando tu pago",
            textOf(waitCopyOf(WaitKind.ProofReview, prepaid = true, proofSent = true).title),
        )
    }

    @Test
    fun `el detalle sabe si ya hay comprobante enviado por proofAttempt`() {
        fun ui(proofAttempt: Int) =
            requireNotNull(
                detail(status = "validando", paymentIntent = "prepaid", proofAttempt = proofAttempt)
                    .copy(currentWait = serverWait("proof_review", 10, 600))
                    .toDetailUi(anchorNanos = anchor),
            )

        assertFalse(ui(0).proofSent)
        assertTrue(ui(1).proofSent)
        assertTrue(ui(0).prepaid)
    }

    /** El cajero ya no valida llamando (Jesús, 2026-12-29). */
    @Test
    fun `ningun texto de la app anuncia una llamada para confirmar`() {
        assertFalse(strings.contains("te llamen"))
        assertFalse(strings.contains("llamaremos"))
    }

    @Test
    fun `el metodo de pago solo se dice cuando se sabe`() {
        fun method(intent: String) =
            requireNotNull(detail(status = "pending_acceptance", paymentIntent = intent).toDetailUi(anchor)).payMethod

        assertEquals(PayMethod.Cash, method("pending_cash"))
        assertEquals(PayMethod.Yape, method("pending_yape"))
        assertEquals(PayMethod.Prepaid, method("prepaid"))
        assertNull(method("pending_mixed"))
        assertNull(method("metodo_nuevo"))
    }

    private fun textOf(id: Int): String {
        val name = requireNotNull(namesById[id]) { "recurso $id sin nombre" }
        val raw = Regex("""<string name="$name">(.*?)</string>""").find(strings)?.groupValues?.get(1)
        return requireNotNull(raw) { "$name no está en strings.xml" }.replace("\\'", "'")
    }

    private companion object {
        val strings = File("src/main/res/values/strings.xml").readText()
        val namesById: Map<Int, String> = R.string::class.java.fields.associate { it.getInt(null) to it.name }
    }
}
