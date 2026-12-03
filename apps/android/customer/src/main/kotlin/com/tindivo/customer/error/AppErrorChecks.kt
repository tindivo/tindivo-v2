package com.tindivo.customer.error

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.AppError
import com.tindivo.customer.config.ConfigService

private const val HTTP_UNAUTHORIZED = 401
private const val HTTP_NOT_FOUND = 404

/** Pasó por el refresco y el servidor sigue sin reconocer la sesión. */
internal fun AppError.isUnauthorized(): Boolean =
    this is AppError.Known && (code == ApiErrorCode.Unauthorized || status == HTTP_UNAUTHORIZED)

/** El recurso no existe, o no es de esta persona (la API responde 404 en ambos casos). */
internal fun AppError.isNotFound(): Boolean =
    this is AppError.Known && (code == ApiErrorCode.NotFound || status == HTTP_NOT_FOUND)

/** Un 426 (la app quedó por debajo de la versión mínima) lleva al flujo de «Actualiza la app»; otro error no hace nada. */
internal fun ConfigService.reportIfUpgradeRequired(error: AppError?) {
    if (error is AppError.UpgradeRequired) reportUpgradeRequired(error.minVersion)
}
