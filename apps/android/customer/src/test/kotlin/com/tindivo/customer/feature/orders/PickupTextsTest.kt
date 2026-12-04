package com.tindivo.customer.feature.orders

import com.tindivo.customer.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized
import java.io.File

/** Un estado de un pedido para recoger y lo que la persona debe ver en él. */
internal data class PickupRow(
    val caso: String,
    val status: String,
    val prepaid: Boolean = false,
    val proofSent: Boolean = false,
    val title: String,
    val subtitle: String,
    val art: OrderArt,
) {
    override fun toString(): String = caso
}

/**
 * El titular y la ilustración de un pedido para RECOGER, estado por estado (observación 10 de Jesús). Se lee el texto
 * real de `strings.xml` (sin SDK no hay recursos que resolver) y se compara con la tabla de abajo: cambiar un texto de
 * recojo por el de delivery rompe la fila.
 */
@RunWith(Parameterized::class)
internal class PickupTextsTest(
    private val row: PickupRow,
) {
    private val hero: OrderHero
    private val headline: OrderHeadline

    init {
        val payment = PaymentFacts(prepaid = row.prepaid, proofSent = row.proofSent, verified = false)
        headline = headlineOf(orderPhaseOf(row.status, cancelReason = null), row.status, payment, isPickup = true)
        hero = (headline as OrderHeadline.Progress).hero
    }

    @Test
    fun `el titular y la ilustracion de recojo dicen lo de recojo`() {
        assertEquals("${row.caso}: título", row.title, textOf(hero.titleRes()))
        assertEquals("${row.caso}: frase", row.subtitle, hero.subtitleRes()?.let(::textOf))
        assertEquals(
            "${row.caso}: ilustración",
            row.art,
            orderArtOf(headline, waitingForBusiness = false, driverAtDoor = false),
        )
    }

    @Test
    fun `ningun texto de recojo habla de motorizado ni de ruta`() {
        val texts = listOfNotNull(textOf(hero.titleRes()), hero.subtitleRes()?.let(::textOf))

        texts.forEach { assertFalse("${row.caso}: «$it» es de delivery", "motorizado" in it || "ruta" in it) }
    }

    companion object {
        private val strings = File("src/main/res/values/strings.xml").readText()
        private val namesById: Map<Int, String> =
            R.string::class.java.fields.associate { it.getInt(null) to it.name }

        private fun textOf(id: Int): String {
            val name = requireNotNull(namesById[id]) { "recurso $id sin nombre" }
            val raw = Regex("""<string name="$name">(.*?)</string>""").find(strings)?.groupValues?.get(1)
            return requireNotNull(raw) { "$name no está en strings.xml" }.replace("\'", "'")
        }

        private const val RECIBIDO = "Pedido recibido"
        private const val CONFIRMANDO = "Estamos confirmándolo con el restaurante"

        // Pendiente: `Delivered` no distingue recojo (hace falta un valor nuevo en OrderModels.kt); hoy comparte
        // texto e imagen con delivery, y la fila de «entregado» lo deja anotado.
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun tabla(): List<PickupRow> =
            listOf(
                PickupRow(
                    "validando",
                    "validando",
                    title = RECIBIDO,
                    subtitle = "Te llamaremos para confirmar tu pedido",
                    art = OrderArt.Waiting,
                ),
                PickupRow(
                    "pendiente de aceptar",
                    "pending_acceptance",
                    title = RECIBIDO,
                    subtitle = CONFIRMANDO,
                    art = OrderArt.Waiting,
                ),
                PickupRow(
                    "prepago pendiente",
                    "pending_acceptance",
                    prepaid = true,
                    title = RECIBIDO,
                    subtitle = "Esperando confirmación de disponibilidad",
                    art = OrderArt.Waiting,
                ),
                PickupRow(
                    "prepago por pagar",
                    "awaiting_payment",
                    prepaid = true,
                    title = RECIBIDO,
                    subtitle = "Restaurante confirmó. Paga ahora",
                    art = OrderArt.Preparing,
                ),
                PickupRow(
                    "prepago con comprobante",
                    "validando",
                    prepaid = true,
                    proofSent = true,
                    title = RECIBIDO,
                    subtitle = "Verificando tu comprobante de pago",
                    art = OrderArt.Preparing,
                ),
                PickupRow(
                    "prepago verificado",
                    "confirmed",
                    prepaid = true,
                    proofSent = true,
                    title = RECIBIDO,
                    subtitle = "Pago verificado. En preparación",
                    art = OrderArt.Preparing,
                ),
                PickupRow("confirmado", "confirmed", title = RECIBIDO, subtitle = CONFIRMANDO, art = OrderArt.Waiting),
                PickupRow(
                    "preparando",
                    "preparing",
                    title = "Preparando",
                    subtitle = "Tu pedido está en cocina",
                    art = OrderArt.Preparing,
                ),
                PickupRow(
                    "listo para recoger",
                    "ready_for_pickup",
                    title = "Listo para recoger",
                    subtitle = "Tu pedido te espera en el local. Pasa a recogerlo.",
                    art = OrderArt.PickupReady,
                ),
                PickupRow(
                    "entregado",
                    "delivered",
                    title = "Entregado",
                    subtitle = "¡Buen provecho!",
                    art = OrderArt.Delivered,
                ),
            )
    }
}
