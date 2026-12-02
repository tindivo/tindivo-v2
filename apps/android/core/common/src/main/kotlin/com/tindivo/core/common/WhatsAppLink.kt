package com.tindivo.core.common

import java.net.URLEncoder

/** Solo los dígitos de [phone], o `null` si no queda ninguno (`SupportContact.whatsappDigits`, `StoreWhatsapp.whatsappDigits`). */
fun whatsappDigits(phone: String?): String? = phone?.filter { it in '0'..'9' }?.takeIf { it.isNotEmpty() }

/** `https://wa.me/51987654321` desde `+51987654321`; `null` si no queda ningún dígito (`OrderingMode.whatsappUri`). */
fun whatsappUri(number: String): String? = whatsappDigits(number)?.let { "https://wa.me/$it" }

/** `tel:+51987654321`; `null` si no queda ningún dígito (`OrderingMode.telUri`). Conserva el `+`. */
fun telUri(number: String): String? =
    number.filter { it.isDigit() || it == '+' }.takeIf { it.any(Char::isDigit) }?.let { "tel:$it" }

/**
 * El enlace `wa.me` con [text] prellenado (`SupportContact.whatsappLink`). [digits] ya son solo dígitos
 * ([whatsappDigits]). `URLEncoder` deja el espacio como «+» y `encodeURIComponent` como «%20»: aquí va «%20».
 *
 * Diferencia conocida con `StoreWhatsapp.encodeUriComponent`: `URLEncoder` escapa `~`, `!`, `'`, `(`, `)` y deja `*`
 * sin escapar; `encodeURIComponent` hace lo contrario. No se unifica aquí para no cambiar comportamiento.
 */
fun whatsappLink(
    digits: String,
    text: String,
): String {
    val encoded = URLEncoder.encode(text, "UTF-8").replace("+", "%20")
    return "https://wa.me/$digits?text=$encoded"
}
