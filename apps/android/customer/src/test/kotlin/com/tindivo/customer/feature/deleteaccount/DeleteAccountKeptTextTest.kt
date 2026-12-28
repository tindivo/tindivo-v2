package com.tindivo.customer.feature.deleteaccount

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.customer.R
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode

/** Qué se dice de las capturas de los pagos al borrar la cuenta (Jesús, 2026-12-28): lo que hace la migración 0317. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w360dp-h800dp-xhdpi")
class DeleteAccountKeptTextTest {
    @get:Rule
    val composeRule = createComposeRule()

    @After
    fun normalFont() = RuntimeEnvironment.setFontScale(1f)

    @Test
    fun `dice cuando se borran las capturas de los pagos, con el texto aprobado`() {
        val body = RuntimeEnvironment.getApplication().getString(R.string.delete_account_kept_body)

        assertTrue(body, body.endsWith("tu comentario se borra. $APROBADO"))
    }

    @Test
    fun `con la letra al doble se sigue pudiendo llegar a lo de abajo`() {
        RuntimeEnvironment.setFontScale(2f)
        composeRule.setContent {
            TindivoTheme {
                DeleteAccountScreen(
                    state = DeleteAccountUiState(),
                    onTyped = {},
                    onDelete = {},
                    onBack = {},
                    onOpenOrders = {},
                )
            }
        }

        composeRule.onNodeWithText("Cuánto tarda").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Borrar mi cuenta definitivamente").performScrollTo().assertIsDisplayed()
    }

    private companion object {
        const val APROBADO =
            "Las capturas de tus pagos se borran 90 días después de que borres tu cuenta. Si un pedido tiene " +
                "una devolución o un reclamo sin cerrar, guardamos solo las capturas de ese pedido hasta que se " +
                "cierre, y las borramos 90 días después."
    }
}
