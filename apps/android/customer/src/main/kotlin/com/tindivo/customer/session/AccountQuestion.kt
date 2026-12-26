package com.tindivo.customer.session

/** Qué contestó Auth a «¿sigue existiendo esta cuenta?». */
enum class AccountAnswer {
    /** Auth dijo, con un token válido de esa cuenta, que ya no existe. Es lo único que prueba el borrado. */
    Gone,

    /** Contestó otra cosa (existe, la sesión se revocó, el token venció): no prueba el borrado. */
    NotProven,

    /** No contestó (sin red, a destiempo, un 5xx o un 429): se le puede volver a preguntar. */
    NoAnswer,
}

/**
 * La pregunta a Auth por una cuenta, con el token que tenía al crearla. Sirve también después de cerrar su sesión, aunque
 * ya haya entrado otra: el token solo viaja a Auth y solo pregunta por su cuenta. Deja de servir cuando vence ([expired]).
 */
interface AccountQuestion {
    val expired: Boolean

    suspend fun ask(): AccountAnswer
}
