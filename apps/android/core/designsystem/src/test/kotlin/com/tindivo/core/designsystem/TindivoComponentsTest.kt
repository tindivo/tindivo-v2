package com.tindivo.core.designsystem

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTouchHeightIsEqualTo
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode

/** Lo que las piezas del rediseño del 2026-12-29 prometen: tamaño al tacto, papel para TalkBack y altos que no saltan. */
@RunWith(RobolectricTestRunner::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w390dp-h780dp-xhdpi")
class TindivoComponentsTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun show(content: @Composable () -> Unit) = composeRule.setContent { TindivoTheme { content() } }

    private fun role(role: Role) = SemanticsMatcher.expectValue(SemanticsProperties.Role, role)

    @Test
    fun `una fila elegible mide lo mismo elegida o no y es un boton de radio`() {
        var selected by mutableStateOf(false)
        show {
            TindivoChoiceRow(
                selected = selected,
                title = "Efectivo",
                onClick = { selected = true },
                modifier = Modifier.testTag("fila"),
            )
        }
        val row = composeRule.onNodeWithTag("fila")
        row.assertIsNotSelected().assert(role(Role.RadioButton))
        val before = row.getUnclippedBoundsInRoot().height
        row.performClick()
        row.assertIsSelected()
        assertEquals(before, row.getUnclippedBoundsInRoot().height)
    }

    @Test
    fun `los botones suaves se tocan en 48 dp aunque se vean mas bajos`() {
        show {
            Column {
                TindivoSoftButton(text = "Copiar", onClick = {})
                TindivoSecondaryButton(text = "Volver al menú", onClick = {})
            }
        }
        composeRule.onNodeWithText("Copiar").assertTouchHeightIsEqualTo(48.dp)
        composeRule.onNodeWithText("Volver al menú").assertHeightIsAtLeast(48.dp)
    }

    @Test
    fun `el boton con importe se lee como una sola frase y apagado no responde`() {
        var clicks by mutableIntStateOf(0)
        show {
            TindivoAmountButton(
                text = "Continuar",
                amount = "S/ 58.50",
                description = "Continuar, S/ 58.50",
                onClick = { clicks++ },
                enabled = false,
            )
        }
        val button = composeRule.onNodeWithContentDescription("Continuar, S/ 58.50")
        button.assert(role(Role.Button)).assertIsNotEnabled().performClick()
        assertEquals(0, clicks)
    }

    /** TalkBack activa un botón por su acción de clic: el toque con el dedo funciona aunque falte. */
    @Test
    fun `el boton con importe ofrece su clic al lector de pantalla y lo cumple`() {
        var clicks by mutableIntStateOf(0)
        show {
            TindivoAmountButton(
                text = "Continuar",
                amount = "S/ 58.50",
                description = "Continuar, S/ 58.50",
                onClick = { clicks++ },
            )
        }
        val button = composeRule.onNodeWithContentDescription("Continuar, S/ 58.50")
        button
            .assert(role(Role.Button))
            .assertIsEnabled()
            .assertHasClickAction()
            .performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(1, clicks)
    }

    @Test
    fun `el selector marca un solo segmento y avisa cual se toco`() {
        var selected by mutableIntStateOf(0)
        show {
            TindivoSegments(
                options =
                    listOf(
                        SegmentOption("Delivery", TindivoIcons.LocalShipping),
                        SegmentOption("Recojo", TindivoIcons.Storefront),
                    ),
                selected = selected,
                onSelect = { selected = it },
            )
        }
        composeRule.onNodeWithText("Delivery").assertIsSelected()
        composeRule
            .onNodeWithText("Recojo")
            .assertIsNotSelected()
            .assertHeightIsAtLeast(48.dp)
            .performClick()
        composeRule.onNodeWithText("Recojo").assertIsSelected()
        composeRule.onNodeWithText("Delivery").assertIsNotSelected()
    }

    @Test
    fun `el campo conserva su etiqueta al escribir`() {
        var text by mutableStateOf("")
        show { TindivoField(value = text, onValueChange = { text = it }, label = "Dirección") }
        composeRule.onNodeWithText("Dirección").performTextInput("Jr. Lima 214")
        assertEquals("Jr. Lima 214", text)
        composeRule.onNodeWithText("Dirección").assertExists()
        composeRule.onNodeWithText("Jr. Lima 214").assertExists()
    }
}
