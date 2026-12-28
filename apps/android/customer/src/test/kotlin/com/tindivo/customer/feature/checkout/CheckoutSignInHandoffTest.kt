package com.tindivo.customer.feature.checkout

import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.tindivo.core.designsystem.TindivoTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/**
 * Sin sesión, «Continuar» abre Entrar sin pantalla intermedia, y atrás desde Entrar deja en la bolsa. Se arma el mismo
 * recorrido que `AppNavHost` (bolsa → checkout → Entrar) con la pantalla real del checkout, y se cuentan las
 * navegaciones: abrir Entrar es UNA, por más que la pantalla recomponga o vuelva a componerse.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class CheckoutSignInHandoffTest {
    @get:Rule
    val compose = createComposeRule()

    private var opened = 0
    private var phase by mutableStateOf(CheckoutPhase.SignInRequired)
    private var sessionActive = false
    private var ticks by mutableIntStateOf(0)

    private val noSheets =
        CheckoutSheetActions({}, {}, {}, {}, {}, {}, onProfileCompleted = {})
    private val form =
        CheckoutFormActions({}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, sheets = noSheets)

    private fun launch() =
        compose.setContent {
            val nav = rememberNavController()
            TindivoTheme {
                NavHost(nav, startDestination = "bag") {
                    composable("bag") {
                        Text("Bolsa con Medio pollo")
                        Button(onClick = { nav.navigate("checkout") }) { Text("Continuar") }
                    }
                    composable("checkout") {
                        ticks // leerlo hace que esta pantalla recomponga cada vez que cambia
                        CheckoutScreen(
                            state = CheckoutUiState(phase = phase),
                            actions =
                                CheckoutActions(
                                    onBack = { nav.popBackStack() },
                                    onOrderOpened = { _, _ -> },
                                    onOpenOrders = {},
                                    onSignIn = {
                                        opened++
                                        nav.navigate("signin")
                                    },
                                    onSeeBusinesses = {},
                                ),
                            form = form,
                            sessionSignedIn = { sessionActive },
                        )
                    }
                    composable("signin") {
                        Text("Pantalla Entrar")
                        Button(onClick = { nav.popBackStack() }) { Text("Atrás desde Entrar") }
                    }
                }
            }
        }

    private fun continuar() {
        compose.onNodeWithText("Continuar").performClick()
        compose.waitForIdle()
    }

    @Test
    fun sinSesion_continuarAbreEntrarDirectoYUnaSolaVez() {
        launch()
        continuar()
        compose.onNodeWithText("Pantalla Entrar").assertExists()
        assertEquals(1, opened)
        // Recomponer el checkout (mientras Entrar está encima o al volver) no navega de nuevo.
        ticks++
        compose.waitForIdle()
        assertEquals(1, opened)
    }

    @Test
    fun atrasDesdeEntrar_dejaEnLaBolsaYSinBucle() {
        launch()
        continuar()
        compose.onNodeWithText("Atrás desde Entrar").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Bolsa con Medio pollo").assertExists()
        compose.onNodeWithText("Continuar").assertExists()
        assertEquals(1, opened)
        ticks++
        compose.waitForIdle()
        assertEquals(1, opened)
    }

    @Test
    fun conSesion_elCheckoutCargaYNoAbreEntrar() {
        phase = CheckoutPhase.Loading
        launch()
        continuar()
        compose.onNodeWithText("Pantalla Entrar").assertDoesNotExist()
        assertEquals(0, opened)
    }

    @Test
    fun vuelveDeEntrarConSesionPeroLaFaseAunDiceSinSesion_noVaALaBolsa() {
        launch()
        continuar()
        // Entró: la sesión ya existe, pero el checkout todavía no se enteró (la fase sigue en SignInRequired).
        sessionActive = true
        compose.onNodeWithText("Atrás desde Entrar").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Bolsa con Medio pollo").assertDoesNotExist()
        assertEquals(1, opened)
        // El checkout se entera: carga, sin volver a abrir Entrar.
        phase = CheckoutPhase.Loading
        compose.waitForIdle()
        compose.onNodeWithText("Pantalla Entrar").assertDoesNotExist()
        assertEquals(1, opened)
    }

    @Test
    fun entraYLuegoSale_dentroDelCheckout_vuelveAAbrirEntrarUnaVez() {
        phase = CheckoutPhase.Loading
        launch()
        continuar()
        phase = CheckoutPhase.SignInRequired
        compose.waitForIdle()
        assertEquals(1, opened)
    }
}
