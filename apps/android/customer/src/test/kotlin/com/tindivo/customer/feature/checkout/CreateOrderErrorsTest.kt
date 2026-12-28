package com.tindivo.customer.feature.checkout

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.ApiResult
import com.tindivo.core.network.AppError
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Todo lo que puede contestar `POST /customer/orders`: con cuáles consta que ese envío no creó nada y con cuáles sigue la
 * duda (CA-CHK-17). Un 409 `conflict` son las dos cosas según el motivo, y uno que no se conoce es duda.
 */
class CreateOrderErrorsTest : LedgerTestBase() {
    private fun outcome(error: AppError) = ApiResult.Failure(error).toAttemptOutcome()

    private fun conflict(
        detail: String?,
        reason: String? = null,
    ) = AppError.Known(ApiErrorCode.Conflict, HTTP_CONFLICT, detail, reason = reason)

    @Test
    fun `rechazos ciertos`() {
        listOf(
            AppError.UpgradeRequired("9.0.0"),
            AppError.Known(ApiErrorCode.Unauthorized, 401, null),
            AppError.Known(ApiErrorCode.Forbidden, 403, "Verifica tu número de WhatsApp antes de hacer un pedido."),
            AppError.Known(ApiErrorCode.Forbidden, 403, "El restaurante está pausado temporalmente."),
            AppError.Known(ApiErrorCode.Forbidden, 403, "x", reason = "prepay_required"),
            AppError.Known(ApiErrorCode.NotFound, 404, "x"),
            AppError.Known(ApiErrorCode.ValidationError, 422, "x"),
            AppError.Known(ApiErrorCode.ValidationError, 422, "x", reason = "item_unavailable"),
            conflict("x", reason = "payment_blocked"),
            conflict("x", reason = "business_unavailable"),
            conflict("x", reason = "total_changed"),
            conflict("Este restaurante no está disponible para recibir pedidos."),
            conflict("El restaurante está cerrado ahora. Abre hoy a las 18:00."),
            conflict("El restaurante está cerrado ahora. Revisa su horario de atención."),
            conflict("El restaurante todavía no ha confirmado que atiende hoy. Inténtalo más tarde."),
            conflict("Este negocio no acepta pedidos con delivery. Pide por WhatsApp desde su página."),
            conflict("Este negocio no acepta recojo en local."),
        ).forEach { assertEquals(it.toString(), AttemptOutcome.Rejected, outcome(it)) }
    }

    @Test
    fun `con estos sigue la duda`() {
        listOf(
            conflict("Solicitud idéntica en proceso; reintenta en un momento"),
            conflict("Un conflicto que esta versión no conoce"),
            conflict("Un conflicto que esta versión no conoce", reason = "motivo_nuevo"),
            conflict(null),
            AppError.Known(ApiErrorCode.RateLimited, 429, "x"),
            AppError.Known(ApiErrorCode.InternalError, 500, "x"),
            AppError.Known(ApiErrorCode.InternalError, 500, "x", reason = "business_unavailable"),
            AppError.Unknown("codigo_nuevo", "El restaurante está cerrado ahora.", HTTP_CONFLICT),
            AppError.Unknown(null, null, 504),
            network.error,
        ).forEach { assertEquals(it.toString(), AttemptOutcome.Unknown, outcome(it)) }
    }

    @Test
    fun `tras el rechazo por local cerrado el siguiente toque se envia ya, con la misma clave`() =
        runTest {
            val closed = ApiResult.Failure(conflict("El restaurante está cerrado ahora. Abre hoy a las 18:00."))
            lookup.next = LookupResult.NotFound
            val sender = Sender(closed, ok)

            assertEquals(PlaceResult.Failed(closed.error), ledger().place(A, cart(), {}, sender::send))
            assertEquals(PlaceResult.Created("ok"), ledger().place(A, cart(), {}, sender::send))

            assertEquals(listOf(key(1), key(1)), sender.keys)
        }

    /** Los textos sin `reason` son los de la ruta: si allí cambian o aparece otro 409, esto lo dice. */
    @Test
    fun `cada 409 conflict de la ruta es un rechazo cierto`() {
        val route = File("../../../apps/api/app/api/v1/customer/orders/route.ts").readText()
        val blocks = Regex("""problem\('conflict', \{(.*?)requestId""", RegexOption.DOT_MATCHES_ALL).findAll(route)
        val details =
            blocks
                .flatMap { Regex("""['`]([A-ZÁÉÍÓÚ][^'`]+)['`]""").findAll(it.groupValues[1]) }
                .map { it.groupValues[1] }
                .toList()

        assertTrue("No se encontraron los textos de la ruta: $details", details.size >= KNOWN_CONFLICT_TEXTS)
        details.forEach { assertEquals(it, AttemptOutcome.Rejected, outcome(conflict(it))) }
    }

    private companion object {
        const val HTTP_CONFLICT = 409
        const val KNOWN_CONFLICT_TEXTS = 6
    }
}
