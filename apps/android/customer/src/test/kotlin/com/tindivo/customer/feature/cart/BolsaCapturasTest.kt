package com.tindivo.customer.feature.cart

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.support.UNAVAILABLE_AMOUNT
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * Capturas de la Bolsa (workflow de pruebas de UI, capa L3, piloto): la pantalla real con datos falsos, sin red ni
 * Hilt. Cada subclase fija el ancho; el nombre de cada archivo lleva el ID de la matriz (BOL-01, BOL-02, T-06).
 * Las referencias viven en `src/test/screenshots` y `verifyRoborazziDevDebug` falla ante cualquier diferencia.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
// Sin Conscrypt: Robolectric lo instala como proveedor de seguridad de la JVM y rompe las pruebas de Tink (sesion) que
// comparten proceso con estas (NoSuchAlgorithmException al verificar el JAR del proveedor JCE).
@ConscryptMode(ConscryptMode.Mode.OFF)
abstract class BolsaCapturasBase(
    private val perfil: String,
) {
    @get:Rule
    val composeRule = createComposeRule()

    private val sinAcciones = CartActions({}, {}, {}, { _, _, _ -> }, { _, _ -> }, {}, {})

    private val conDosProductos =
        CartUiState.Filled(
            bag = BagRef(viewer = null, fingerprint = "huella"),
            businessId = "negocio-1",
            businessName = "Pollería Don Lucho",
            lines =
                listOf(
                    CartLineUi(
                        signature = "a",
                        name = "Pollo a la brasa",
                        options = listOf(CartOptionUi("Tamaño", "1/4")),
                        note = "sin ají",
                        quantity = 2,
                        total = "S/ 50.00",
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
            subtotal = "S/ 58.50",
        )

    /** CA-CRT-05: el pollo agotado lleva su aviso y el botón, activo, dice qué quitar. */
    private val conLineaAgotada =
        conDosProductos.copy(
            lines = conDosProductos.lines.mapIndexed { i, l -> if (i == 0) l.copy(issue = LineIssue.SoldOut) else l },
            gate = ContinueGate.InvalidLines,
        )

    /** CA-CRT-14: la carta no respondió; «Continuar» pasa a «Reintentar» y la bolsa avisa. */
    private val conCartaCaida = conDosProductos.copy(gate = ContinueGate.Retry)

    /** CA-CRT-15: un importe roto: «—» en la línea, en el «Subtotal» y en la píldora. */
    private val conImporteRoto =
        conDosProductos.copy(
            lines =
                conDosProductos.lines.mapIndexed { i, l ->
                    if (i == 0) l.copy(issue = LineIssue.PriceUnavailable, total = UNAVAILABLE_AMOUNT) else l
                },
            subtotal = UNAVAILABLE_AMOUNT,
            gate = ContinueGate.UnreadableAmount,
        )

    /** CA-CRT-07: negocio cerrado, con su hora y la salida a otros restaurantes. */
    private val conNegocioCerrado =
        conDosProductos.copy(gate = ContinueGate.Closed, closed = BagClosed("19:00", daysAhead = 0, opensDay = "sáb"))

    private fun captura(
        nombre: String,
        estado: CartUiState,
        escalaDeFuente: Float = 1f,
    ) {
        composeRule.setContent {
            val base = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(base.density, escalaDeFuente)) {
                TindivoTheme { CartScreen(state = estado, actions = sinAcciones) }
            }
        }
        composeRule.onRoot().captureRoboImage("src/test/screenshots/bolsa_${nombre}_$perfil.png")
    }

    @Test
    fun `BOL-02 con dos productos`() = captura("con2", conDosProductos)

    @Test
    fun `BOL-03 con una linea agotada`() = captura("agotada", conLineaAgotada)

    @Test
    fun `BOL-04 con la carta caida`() = captura("carta_caida", conCartaCaida)

    @Test
    fun `BOL-05 con un importe roto`() = captura("importe_roto", conImporteRoto)

    @Test
    fun `BOL-06 con el negocio cerrado`() = captura("cerrado", conNegocioCerrado)

    @Test
    fun `BOL-01 vacia`() = captura("vacia", CartUiState.Empty)

    @Test
    fun `T-06 con dos productos y fuente 2_0`() = captura("con2_fuente2", conDosProductos, escalaDeFuente = 2f)
}

@Config(qualifiers = "w390dp-h844dp-xhdpi")
class BolsaCapturasTelefonoTest : BolsaCapturasBase("390dp")

@Config(qualifiers = "w753dp-h1205dp-xhdpi")
class BolsaCapturasTabletTest : BolsaCapturasBase("753dp")
