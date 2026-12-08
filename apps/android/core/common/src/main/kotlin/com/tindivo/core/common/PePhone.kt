package com.tindivo.core.common

/** Un celular de Perú tiene 9 dígitos y empieza en 9. */
const val PE_PHONE_DIGITS = 9
private const val PE_COUNTRY_CODE = "51"
private const val PE_PREFIX = "+51"
private const val INTERNATIONAL_PREFIX_DIGITS = 2
private val PE_PHONE = Regex("""^9\d{8}$""")

/**
 * Solo los 9 dígitos locales, sin `+51`, `0051` ni `51` (el campo ya pinta su `+51`). Un `+51` pegado se quita aunque
 * venga solo; lo que no cabe en un celular de 9 dígitos no se rellena con basura. Es `FieldRules.localPePhone`.
 *
 * Ojo: `Char.isDigit` acepta dígitos Unicode (árabes, de ancho completo) y los deja pasar a este paso; es la validación
 * ([isValidPePhone], con `\d` ASCII) la que los rechaza. Se replica tal cual, sin cambiar comportamiento.
 */
fun localPePhone(phone: String): String {
    val raw = phone.trim()
    val digits = raw.filter(Char::isDigit)
    val withoutPrefix =
        when {
            raw.startsWith("+$PE_COUNTRY_CODE") -> digits.drop(PE_COUNTRY_CODE.length)
            digits.startsWith("00$PE_COUNTRY_CODE") -> digits.drop(PE_COUNTRY_CODE.length + INTERNATIONAL_PREFIX_DIGITS)
            else -> digits
        }
    return if (withoutPrefix.length > PE_PHONE_DIGITS && withoutPrefix.startsWith(PE_COUNTRY_CODE)) {
        withoutPrefix.drop(PE_COUNTRY_CODE.length)
    } else {
        withoutPrefix
    }
}

/** `true` si [phone], normalizado con [localPePhone], es un celular de Perú (9 dígitos ASCII que empiezan en 9). */
fun isValidPePhone(phone: String): Boolean = PE_PHONE.matches(localPePhone(phone))

/**
 * Validación SIN normalizar de `PhoneVerifyViewModel` (`^9[0-9]{8}$`): [phone] ya debe venir como 9 dígitos locales.
 * Más estricta que [isValidPePhone]: `+51987654321` o `987 654 321` no pasan aquí.
 */
fun isLocalPePhone(phone: String): Boolean = PE_PHONE.matches(phone)

/** Lo que queda en el campo «Celular» tras cada tecla o pegado: solo dígitos y nunca más de 9. */
fun normalizePePhoneInput(value: String): String = localPePhone(value).take(PE_PHONE_DIGITS)

/**
 * `+51987654321` desde cualquier forma admitida, o `null` si no es un celular de Perú.
 *
 * Es NUEVA y no tiene original: `PhoneVerifyViewModel` arma `"+51"` + `phone` sin normalizar (solo valida con la regex
 * de [isLocalPePhone]). Esta normaliza antes, así que es más laxa que ese flujo.
 */
fun peE164OrNull(phone: String): String? = localPePhone(phone).takeIf(::isLocalPePhone)?.let { "$PE_PREFIX$it" }

/**
 * Un celular de Perú para MOSTRAR: `+51 923 642 122`. Solo presentación (lo guardado y lo enviado no cambia). Si
 * [phone] no es un celular peruano, se devuelve tal cual: no se inventa formato para lo que no se reconoce.
 */
fun displayPePhone(phone: String): String {
    val local = peE164OrNull(phone)?.removePrefix(PE_PREFIX) ?: return phone
    return "$PE_PREFIX ${local.chunked(PE_PHONE_GROUP).joinToString(" ")}"
}

private const val PE_PHONE_GROUP = 3
