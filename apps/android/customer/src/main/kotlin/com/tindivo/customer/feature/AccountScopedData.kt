package com.tindivo.customer.feature

/**
 * Algo que una feature guarda en el aparato a nombre de una cuenta y que se borra cuando esa cuenta se borra. Cada
 * feature lo aporta al conjunto que recorre la limpieza de cuenta borrada (`DeletedAccountCleanup`) sin que esta
 * importe la feature. [forgetAccount] olvida solo lo de esa cuenta, nunca lo de otra, y repetirlo no hace daño; un
 * fallo se lanza: la limpieza deja la cuenta pendiente y lo reintenta.
 */
fun interface AccountScopedData {
    suspend fun forgetAccount(accountId: String)
}
