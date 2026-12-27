package com.tindivo.customer.feature.cart

import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import com.tindivo.customer.support.CapturaV31
import com.tindivo.customer.support.LETRA_GRANDE
import com.tindivo.customer.support.PerfilCaptura
import com.tindivo.customer.support.QUALIFIERS_TABLET
import com.tindivo.customer.support.QUALIFIERS_TELEFONO
import org.junit.Test
import org.robolectric.annotation.Config

/** Bolsa (tablero «Bolsa») dentro del marco de la app: con líneas, extras y nota (BOL-02, T-05). */
abstract class BolsaV31CapturasBase(
    perfil: PerfilCaptura,
) : CapturaV31(perfil) {
    private val estado =
        CartUiState.Filled(
            bag = BagRef(viewer = null, fingerprint = "huella"),
            businessId = "negocio-1",
            businessName = "La Florencia",
            lines =
                listOf(
                    CartLineUi(
                        signature = "a",
                        name = "1/4 de pollo a la brasa",
                        options =
                            listOf(
                                CartOptionUi("Guarnición", "Arroz chaufa"),
                                CartOptionUi("Extras", "Huevo frito"),
                            ),
                        note = "Sin ají, por favor",
                        quantity = 2,
                        total = "S/ 45.00",
                        canIncrease = true,
                        imageUrl = null,
                    ),
                    CartLineUi(
                        signature = "b",
                        name = "Chicha morada 1 L",
                        options = emptyList(),
                        note = null,
                        quantity = 1,
                        total = "S/ 8.50",
                        canIncrease = true,
                        imageUrl = null,
                    ),
                ),
            subtotal = "S/ 53.50",
        )

    protected fun bolsa(
        escalaDeFuente: Float = 1f,
        nombre: String = "bolsa",
        estado: CartUiState = this.estado,
        antes: ComposeContentTestRule.() -> Unit = {},
    ) = captura(nombre, escalaDeFuente = escalaDeFuente, antes = antes) {
        CartScreen(state = estado, actions = CartActions({}, {}, {}, { _, _, _ -> }, { _, _ -> }, {}, {}))
    }

    /** El segundo plato, con [issue]: el botón dice qué hacer y, al tocarlo, lleva a él. */
    protected fun conLinea(issue: LineIssue) =
        estado.copy(
            lines = estado.lines.mapIndexed { i, line -> if (i == 1) line.copy(issue = issue) else line },
            gate = ContinueGate.InvalidLines,
        )

    protected val cerrado =
        estado.copy(gate = ContinueGate.Closed, closed = BagClosed("19:00", daysAhead = 1, opensDay = "mié"))

    @Test
    fun `BOL-02 con lineas, extras y nota`() = bolsa()
}

@Config(qualifiers = QUALIFIERS_TELEFONO)
class BolsaV31CapturasTelefonoTest : BolsaV31CapturasBase(PerfilCaptura.Telefono) {
    @Test
    fun `T-06 bolsa con letra grande`() = bolsa(escalaDeFuente = LETRA_GRANDE)
}

/** Los dos callejones de la auditoría UX (2026-12-26), en el teléfono angosto y con letra grande: todo debe caber. */
@Config(qualifiers = "w360dp-h800dp-xhdpi")
class BolsaSinCallejonesCapturasTest : BolsaV31CapturasBase(PerfilCaptura.Angosto) {
    private val alTocarElBoton: ComposeContentTestRule.() -> Unit = {
        onNodeWithContentDescription("Quita lo agotado para continuar").performClick()
    }

    @Test
    fun `CA-CRT-05 agotado, tras tocar el boton`() =
        bolsa(nombre = "bolsa_agotado", estado = conLinea(LineIssue.SoldOut), antes = alTocarElBoton)

    @Test
    fun `CA-CRT-05 agotado con letra grande, tras tocar el boton`() =
        bolsa(LETRA_GRANDE, "bolsa_agotado", conLinea(LineIssue.SoldOut), alTocarElBoton)

    @Test
    fun `CA-CRT-05 otra causa con letra grande`() =
        bolsa(LETRA_GRANDE, "bolsa_precio_cambiado", conLinea(LineIssue.PriceChanged))

    @Test
    fun `CA-CRT-07 cerrado`() = bolsa(nombre = "bolsa_cerrado", estado = cerrado)

    @Test
    fun `CA-CRT-07 cerrado con letra grande`() = bolsa(LETRA_GRANDE, "bolsa_cerrado", cerrado)
}

@Config(qualifiers = QUALIFIERS_TABLET)
class BolsaV31CapturasTabletTest : BolsaV31CapturasBase(PerfilCaptura.Tablet)
