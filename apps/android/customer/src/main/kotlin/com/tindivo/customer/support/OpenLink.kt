package com.tindivo.customer.support

import android.content.ActivityNotFoundException
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import com.tindivo.customer.R

/**
 * Abre [link] fuera de la app (WhatsApp, el marcador o la web). Si el aparato no tiene con qué abrirlo, la persona se
 * queda en la pantalla: no se cierra la app ni se registra el enlace (puede llevar un mensaje con datos del pedido).
 * Devuelve `false` y llama a [onUnavailable] cuando no se pudo abrir.
 */
internal fun UriHandler.openSafely(
    link: String,
    onUnavailable: () -> Unit = {},
): Boolean =
    try {
        openUri(link)
        true
    } catch (_: IllegalArgumentException) {
        onUnavailable()
        false
    } catch (_: ActivityNotFoundException) {
        onUnavailable()
        false
    }

/** Un abridor de enlaces que, sin app que lo atienda, avisa con un mensaje corto en vez de cerrar la app. */
@Composable
internal fun rememberLinkOpener(): (String) -> Unit {
    val uriHandler = LocalUriHandler.current
    val context = LocalContext.current
    return remember(uriHandler, context) {
        { link ->
            uriHandler.openSafely(link) {
                Toast.makeText(context, R.string.link_unavailable, Toast.LENGTH_SHORT).show()
            }
        }
    }
}
