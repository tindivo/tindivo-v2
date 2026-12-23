package com.tindivo.core.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.UUID

/**
 * PB-1 (0304): el 409 de `POST /customer/orders` por un pago rechazado sin resolver trae `reason: payment_blocked` y
 * `blockingShortId`, el pedido que hay que resolver. El error traducido conserva los dos.
 */
class ErrorMappingPaymentBlockTest {
    @Test
    fun `el 409 payment_blocked conserva la reason y el short_id que bloquea`() {
        val body =
            """{"type":"about:blank","title":"conflict","status":409,"code":"conflict",""" +
                """"reason":"payment_blocked","blockingShortId":"AB2CD3EF",""" +
                """"detail":"No puedes hacer un pedido nuevo hasta resolver el pedido #AB2CD3EF."}"""

        val error = toAppError(409, emptyMap(), body) as AppError.Known

        assertEquals(ApiErrorCode.Conflict, error.code)
        assertEquals("payment_blocked", error.reason)
        assertEquals("AB2CD3EF", error.blockingShortId)
    }

    private fun blockedBy(orderId: String): AppError.Known {
        val body =
            """{"type":"about:blank","title":"conflict","status":409,"code":"conflict",""" +
                """"reason":"payment_blocked","blockingShortId":"AB2CD3EF","blockingOrderId":$orderId}"""
        return toAppError(409, emptyMap(), body) as AppError.Known
    }

    @Test
    fun `el id del pedido que bloquea se lee si viene`() {
        val id = "77777777-7777-4777-8777-777777777777"

        assertEquals(UUID.fromString(id), blockedBy("\"$id\"").blockingOrderId)
    }

    @Test
    fun `un id ilegible no estropea el resto del error`() {
        for (broken in listOf("\"AB2CD3EF\"", "null", "7", "{}")) {
            val error = blockedBy(broken)

            assertNull(broken, error.blockingOrderId)
            assertEquals(broken, "AB2CD3EF", error.blockingShortId)
        }
    }

    @Test
    fun `sin blockingShortId el campo queda nulo`() {
        val body = """{"type":"about:blank","title":"conflict","status":409,"code":"conflict","detail":"x"}"""

        assertNull((toAppError(409, emptyMap(), body) as AppError.Known).blockingShortId)
    }
}
