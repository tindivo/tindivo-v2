package com.tindivo.customer.feature.checkout

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Lo que el explicador del pago adelantado promete: el aviso llega a la app y, si se activó, al celular. */
class CheckoutPrepayTextsTest {
    private val strings = File("src/main/res/values/strings.xml").readText()

    @Test
    fun `el paso 2 del prepago no promete que suena el celular`() {
        assertTrue(
            strings.contains(
                """<string name="checkout_prepay_step2">Te avisamos aquí y, si activaste los avisos, en tu celular.</string>""",
            ),
        )
        assertFalse(strings.contains("suena tu celu"))
    }
}
