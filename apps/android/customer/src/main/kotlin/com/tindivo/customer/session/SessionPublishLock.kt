package com.tindivo.customer.session

import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * La exclusión común entre «cambiar la cuenta visible» y «publicar algo de una cuenta» (CAX-001). Es un candado de JVM
 * (no de corrutinas): el servicio de FCM publica desde un hilo suyo y la sesión cambia desde otro, y un `Mutex` de
 * corrutinas no los excluye a los dos si cada uno toma el suyo.
 *
 * - [SupabaseSessionStore] cambia `state` y `signInGeneration` SIEMPRE dentro de este candado.
 * - [com.tindivo.customer.push.PushPresenter] corre «¿sigue siendo la cuenta?» → pintar dentro de él.
 *
 * Así, o el aviso se pinta antes del cambio de sesión (y el propio cambio lo retira, [whenAccountLeaves]), o ve la
 * sesión nueva y no se pinta. El bloque no es `suspend`: dentro no puede haber una suspensión, y por tanto tampoco un cruce con
 * ningún otro candado de corrutinas.
 *
 * ORDEN DE CANDADOS (nadie los toma al revés): `PushRegistrar.mutex` → `PushPresenter.lock` → este;
 * `SupabaseSessionStore.mutex` → este. Este es siempre el último y nunca se toma otro mientras se tiene.
 */
class SessionPublishLock {
    private val monitor = ReentrantLock()

    @Volatile private var onAccountLeft: () -> Unit = {}

    fun <T> withLock(block: () -> T): T = monitor.withLock(block)

    /**
     * Qué se retira cuando la sesión visible deja de ser la que era (C3-E-R1-01): lo que la cuenta anterior tuviera a la
     * vista, la bandeja de avisos. Corre dentro de este candado y ANTES de que se vea la sesión nueva, así que quien la vea
     * ya no encuentra nada de la anterior, y lo que se pinte de la nueva va después. [action] no toma otro candado, no
     * suspende y no lee el disco ni la red. La última que se registra es la que vale.
     */
    fun whenAccountLeaves(action: () -> Unit) {
        onAccountLeft = action
    }

    /** La sesión visible está cambiando: solo con este candado tomado. Un fallo al retirar no impide cerrar la sesión. */
    internal fun accountLeft() {
        try {
            onAccountLeft()
        } catch (ignored: RuntimeException) {
            // La limpieza del registrador, que va detrás, vuelve a vaciar la bandeja.
        }
    }
}
