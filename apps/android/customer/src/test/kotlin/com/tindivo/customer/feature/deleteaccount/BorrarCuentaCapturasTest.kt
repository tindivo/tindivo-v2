package com.tindivo.customer.feature.deleteaccount

import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import com.tindivo.customer.support.CapturaV31
import com.tindivo.customer.support.LETRA_GRANDE
import com.tindivo.customer.support.PerfilCaptura
import com.tindivo.customer.support.QUALIFIERS_TABLET
import com.tindivo.customer.support.QUALIFIERS_TELEFONO
import org.junit.Test
import org.robolectric.annotation.Config

/** «Borrar mi cuenta»: qué se elimina y qué se conserva, con lo de las capturas de los pagos entero y a la vista. */
abstract class BorrarCuentaCapturasBase(
    perfil: PerfilCaptura,
) : CapturaV31(perfil) {
    protected fun borrarCuenta(escalaDeFuente: Float = 1f) =
        captura(
            "borrar_cuenta",
            escalaDeFuente = escalaDeFuente,
            // El título que va detrás: deja a la vista el final de «Qué se conserva».
            antes = { onNodeWithText("Cuánto tarda").performScrollTo() },
        ) {
            DeleteAccountScreen(
                state = DeleteAccountUiState(),
                onTyped = {},
                onDelete = {},
                onBack = {},
                onOpenOrders = {},
            )
        }
}

@Config(qualifiers = QUALIFIERS_TELEFONO)
class BorrarCuentaCapturasTelefonoTest : BorrarCuentaCapturasBase(PerfilCaptura.Telefono) {
    @Test
    fun `que se conserva al borrar la cuenta`() = borrarCuenta()
}

@Config(qualifiers = "w360dp-h800dp-xhdpi")
class BorrarCuentaCapturasAngostoTest : BorrarCuentaCapturasBase(PerfilCaptura.Angosto) {
    @Test
    fun `que se conserva al borrar la cuenta, con letra grande`() = borrarCuenta(escalaDeFuente = LETRA_GRANDE)
}

@Config(qualifiers = QUALIFIERS_TABLET)
class BorrarCuentaCapturasTabletTest : BorrarCuentaCapturasBase(PerfilCaptura.Tablet) {
    @Test
    fun `que se conserva al borrar la cuenta`() = borrarCuenta()
}
