package com.tindivo.customer.feature.account

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.feature.checkout.CheckoutSheet
import com.tindivo.customer.feature.checkout.CheckoutSheetActions
import com.tindivo.customer.feature.checkout.GpsBlockSheet
import com.tindivo.customer.push.NotificationsToggleRow
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/** CA3.1, CA3.2 y CA3.4: recuperar la ubicación y los avisos cuando se negaron. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
class PermissionsUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val actions = CheckoutSheetActions({}, {}, {}, {}, {}, {}, onProfileCompleted = {})

    @Test
    fun `CA3_1 sin permiso la hoja ofrece Abrir Ajustes y con mala senal no`() {
        composeRule.setContent {
            TindivoTheme { GpsBlockSheet(CheckoutSheet.GpsBlock(noPermission = true, afterRetry = false), actions) }
        }
        composeRule.onNodeWithText("Abrir Ajustes").assertIsDisplayed()
        composeRule.onNodeWithText("Intentar de nuevo").assertIsDisplayed()
    }

    @Test
    fun `CA3_1 con permiso pero sin senal no hay Abrir Ajustes`() {
        composeRule.setContent {
            TindivoTheme { GpsBlockSheet(CheckoutSheet.GpsBlock(noPermission = false, afterRetry = false), actions) }
        }
        composeRule.onNodeWithText("Intentar de nuevo").assertIsDisplayed()
        composeRule.onNodeWithText("Abrir Ajustes").assertDoesNotExist()
    }

    @Test
    fun `CA3_2 la ubicacion concedida no tiene boton y sin permiso muestra Activar`() {
        composeRule.setContent { TindivoTheme { LocationPermissionRow(granted = true, onEnable = {}) } }
        composeRule.onNodeWithText("Activada. Solo se usa mientras tienes la app abierta.").assertIsDisplayed()
        composeRule.onNodeWithText("Activar").assertDoesNotExist()
    }

    @Test
    fun `CA3_2 sin permiso la fila explica para que sirve y ofrece Activar`() {
        composeRule.setContent { TindivoTheme { LocationPermissionRow(granted = false, onEnable = {}) } }
        composeRule.onNodeWithText("Activar").assertIsDisplayed()
        composeRule
            .onNodeWithText(
                "Desactivada. La usamos para ubicar tu puerta en el mapa y para saber si puedes pagar al recibir.",
            ).assertIsDisplayed()
    }

    @Test
    fun `negada para siempre la fila ofrece Abrir Ajustes y no Activar`() {
        var taps = 0
        composeRule.setContent {
            TindivoTheme { LocationPermissionRow(granted = false, deniedForever = true, onEnable = { taps++ }) }
        }
        composeRule.onNodeWithText("Activar").assertDoesNotExist()
        composeRule.onNodeWithText("Abrir Ajustes").assertIsDisplayed().performClick()
        assertEquals(1, taps)
    }

    @Test
    fun `CA3_4 el interruptor apagado muestra la pista y sin pista no`() {
        composeRule.setContent {
            TindivoTheme { NotificationsToggleRow(on = false, onToggle = {}, hint = "Pista de prueba") }
        }
        composeRule.onNodeWithText("Pista de prueba").assertIsDisplayed()
    }

    @Test
    fun `CA3_4 sin pista el interruptor no muestra ninguna linea extra`() {
        composeRule.setContent { TindivoTheme { NotificationsToggleRow(on = false, onToggle = {}, hint = null) } }
        composeRule.onNodeWithText("Pista de prueba").assertDoesNotExist()
        composeRule.onNodeWithText("Avisos de tus pedidos").assertIsDisplayed()
    }
}
