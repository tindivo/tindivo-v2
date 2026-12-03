package com.tindivo.customer.error

import com.tindivo.core.network.ApiErrorCode
import com.tindivo.core.network.AppError
import com.tindivo.core.network.ClientInfo
import com.tindivo.core.network.SystemRepository
import com.tindivo.core.network.createOkHttpClient
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.config.ConfigState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class AppErrorChecksTest {
    private fun known(
        code: ApiErrorCode,
        status: Int,
    ) = AppError.Known(code = code, status = status, detail = null)

    private fun service() =
        ConfigService(
            SystemRepository(
                "http://localhost/api/v1",
                createOkHttpClient(ClientInfo("customer", "1.0.0", "1")),
                Dispatchers.Unconfined,
            ),
            "1.0.0",
            CoroutineScope(Dispatchers.Unconfined),
        )

    @Test
    fun `isUnauthorized reconoce el codigo o el 401 de un error conocido`() {
        assertTrue(known(ApiErrorCode.Unauthorized, 200).isUnauthorized())
        assertTrue(known(ApiErrorCode.InternalError, 401).isUnauthorized())
        assertFalse(known(ApiErrorCode.NotFound, 404).isUnauthorized())
    }

    @Test
    fun `isUnauthorized no se cumple con errores que no son Known`() {
        assertFalse(AppError.Unknown(code = "unauthorized", detail = null, status = 401).isUnauthorized())
        assertFalse(AppError.Network(IOException("x")).isUnauthorized())
        assertFalse(AppError.UpgradeRequired("1.2.0").isUnauthorized())
    }

    @Test
    fun `isNotFound reconoce el codigo o el 404 de un error conocido`() {
        assertTrue(known(ApiErrorCode.NotFound, 200).isNotFound())
        assertTrue(known(ApiErrorCode.InternalError, 404).isNotFound())
        assertFalse(known(ApiErrorCode.Unauthorized, 401).isNotFound())
        assertFalse(AppError.Unknown(code = null, detail = null, status = 404).isNotFound())
    }

    @Test
    fun `un 426 se avisa a ConfigService con la version minima`() {
        val config = service()
        config.reportIfUpgradeRequired(AppError.UpgradeRequired("1.2.0"))
        assertEquals(ConfigState.UpgradeRequired("1.2.0"), config.state.value)
    }

    @Test
    fun `cualquier otro error o ninguno no toca ConfigService`() {
        val config = service()
        config.reportIfUpgradeRequired(AppError.Network(IOException("x")))
        config.reportIfUpgradeRequired(known(ApiErrorCode.Unauthorized, 401))
        config.reportIfUpgradeRequired(null)
        assertEquals(ConfigState.Unknown, config.state.value)
    }
}
