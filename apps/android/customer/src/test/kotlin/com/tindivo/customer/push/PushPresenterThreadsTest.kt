package com.tindivo.customer.push

import com.tindivo.customer.session.FakeBackend
import com.tindivo.customer.session.SessionPublishLock
import com.tindivo.customer.session.SessionState
import com.tindivo.customer.session.SignInResult
import com.tindivo.customer.session.SupabaseSessionStore
import com.tindivo.customer.session.TEST_NOW
import com.tindivo.customer.session.TokenSnapshot
import com.tindivo.customer.session.testClock
import com.tindivo.customer.session.testJwtWithEntry
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlin.coroutines.CoroutineContext

/**
 * CAX-001 con HILOS reales (no corrutinas de prueba): el servicio de FCM pinta desde un hilo suyo y la sesión cambia
 * desde otro. El pintado se detiene DESPUÉS de comprobar la cuenta; desde otro hilo se intenta cerrar o cambiar la
 * sesión y se comprueba que no puede colarse hasta que el aviso se haya pintado, y que lo pintado se retira con la
 * limpieza del cierre.
 */
class PushPresenterThreadsTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private val main = MainLike()

    @After
    fun tearDown() {
        scope.cancel()
        main.close()
    }

    /**
     * El hilo principal como `Dispatchers.Main.immediate`: un solo hilo real, y quien ya está en él sigue en línea sin
     * volver a la cola. Así los colectores de la sesión corren dentro de `SessionPublishLock`, como en la app.
     */
    private class MainLike : CoroutineDispatcher() {
        private val executor = Executors.newSingleThreadExecutor { Thread(it, NAME) }

        override fun isDispatchNeeded(context: CoroutineContext): Boolean = Thread.currentThread().name != NAME

        override fun dispatch(
            context: CoroutineContext,
            block: Runnable,
        ) = executor.execute(block)

        fun close() {
            executor.shutdownNow()
        }

        private companion object {
            const val NAME = "principal-de-prueba"
        }
    }

    private class Rig(
        scope: CoroutineScope,
        publisher: CoroutineDispatcher = Dispatchers.Unconfined,
    ) {
        val backend =
            FakeBackend().apply {
                stored = TokenSnapshot(testJwtWithEntry("e0"), "user-1", TEST_NOW + 3600)
                signInResult = { TokenSnapshot("t-b", "user-b", TEST_NOW + 3600) }
            }
        val publishLock = SessionPublishLock()
        val store = SupabaseSessionStore(backend, testClock, scope, publisher, publishLock)
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val sessionAtShow = mutableListOf<SessionState>()

        val notifications =
            object : FakePushNotifications() {
                override fun show(payload: NativePushPayload) {
                    // Ya pasó la comprobación de la cuenta: aquí otro hilo intenta cambiar la sesión.
                    entered.countDown()
                    check(release.await(WAIT_SECONDS, TimeUnit.SECONDS)) { "la prueba no liberó el pintado" }
                    sessionAtShow += store.state.value
                    super.show(payload)
                }
            }
        val installations = DataStorePushInstallationStore(MemoryDataStore(PushInstallationSnapshot()))
        val presenter = PushPresenter(store, installations, notifications, publishLock)
    }

    private fun interface SessionChange {
        suspend fun run(store: SupabaseSessionStore)
    }

    private fun payload(install: String) =
        NativePushPayload(
            type = "OrderStatusChanged",
            tag = "OrderStatusChanged-AB2C3D4E",
            title = "Pedro va por tu pedido",
            body = "Lo recoge en Pollería Sabor",
            deepLink = "/pedido/AB2C3D4E",
            install = install,
        )

    private fun run(
        publisher: CoroutineDispatcher = Dispatchers.Unconfined,
        changeOn: CoroutineContext = Dispatchers.Default,
        change: SessionChange,
    ) {
        val rig = Rig(scope, publisher)
        runBlocking { rig.store.state.first { it != SessionState.Unknown } }
        // Un lector de la pantalla: con el principal de verdad corre en línea, dentro del candado de la publicación.
        val seen = Collections.synchronizedList(mutableListOf<SessionState>())
        scope.launch(publisher) { rig.store.state.collect { seen += rig.store.state.value } }
        val install =
            runBlocking {
                rig.installations
                    .bindTo("user-1", "e0")
                    .installId
                    .toString()
            }
        val pushed = AtomicReference<Boolean?>(null)

        val pushing = thread { pushed.set(runBlocking { rig.presenter.onPush(payload(install)) }) }
        assertTrue("el pintado no se alcanzó", rig.entered.await(WAIT_SECONDS, TimeUnit.SECONDS))
        val changing = thread { runBlocking { withContext(changeOn) { change.run(rig.store) } } }

        // Mientras el aviso está a medias, el otro hilo NO puede haber cambiado la cuenta visible.
        Thread.sleep(HOLD_MS)
        assertEquals(SessionState.SignedIn("user-1", "e0"), rig.store.state.value)
        assertTrue(changing.isAlive)

        rig.release.countDown()
        pushing.join(JOIN_MS)
        changing.join(JOIN_MS)
        assertFalse("el cambio de sesión quedó trabado", changing.isAlive)
        // El lector recibe el cambio (puede tardar un instante en su hilo).
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS)
        while (seen.lastOrNull() != rig.store.state.value && System.nanoTime() < deadline) Thread.sleep(POLL_MS)
        assertEquals(rig.store.state.value, seen.lastOrNull())

        // Se pintó antes del cambio (con la cuenta de A todavía abierta), nunca después de él.
        assertEquals(true, pushed.get())
        assertEquals(listOf<SessionState>(SessionState.SignedIn("user-1", "e0")), rig.sessionAtShow)
        assertFalse(rig.store.state.value == SessionState.SignedIn("user-1", "e0"))

        // Y lo pintado de A no sobrevive al cierre: la limpieza que acompaña al cambio de cuenta lo retira.
        runBlocking { rig.presenter.closeAccount { } }
        assertTrue(rig.notifications.visible.isEmpty())

        // Con la sesión ya nueva, un aviso de A que llega después no se pinta.
        val late = runBlocking { rig.presenter.onPush(payload(install)) }
        assertFalse(late)
        assertEquals(1, rig.notifications.shows.size)
    }

    @Test
    fun `cerrar la sesion desde otro hilo no se cuela entre la comprobacion y el pintado (CAX-001)`() {
        run { store -> store.signOutLocally("user-1") }
    }

    @Test
    fun `cambiar de cuenta desde otro hilo no se cuela entre la comprobacion y el pintado (CAX-001)`() {
        run { store ->
            assertEquals(SignInResult.Success, store.signInWithGoogle("id", "nonce", termsPending = false))
        }
    }

    @Test
    fun `con la sesion publicada en el principal, cerrarla desde otro hilo espera al aviso y no se traba`() {
        run(publisher = main) { store -> store.signOutLocally("user-1") }
    }

    @Test
    fun `con la sesion publicada en el principal, cerrarla desde el mismo principal espera al aviso y no se traba`() {
        run(publisher = main, changeOn = main) { store -> store.signOutLocally("user-1") }
    }

    @Test
    fun `con la sesion publicada en el principal, entrar con B espera al aviso de A y no se traba`() {
        run(publisher = main, changeOn = main) { store ->
            assertEquals(SignInResult.Success, store.signInWithGoogle("id", "nonce", termsPending = false))
        }
    }

    @Test
    fun `un aviso que llega mientras se borra la sesion se pinta con A y la limpieza del cierre lo retira (CAX-001)`() {
        val rig = Rig(scope)
        rig.release.countDown()
        runBlocking { rig.store.state.first { it != SessionState.Unknown } }
        val install =
            runBlocking {
                rig.installations
                    .bindTo("user-1", "e0")
                    .installId
                    .toString()
            }
        // El borrado del disco falla dos veces y se reintenta: el estado visible sigue en A durante todo ese tramo.
        rig.backend.clearFailuresLeft = 2
        val duringClear = mutableListOf<Boolean?>()
        rig.backend.onClear = {
            if (duringClear.isEmpty()) {
                val pushed = AtomicReference<Boolean?>(null)
                val pushing = thread { pushed.set(runBlocking { rig.presenter.onPush(payload(install)) }) }
                pushing.join(JOIN_MS)
                duringClear += pushed.get()
            }
        }

        runBlocking { assertTrue(rig.store.signOutLocally("user-1")) }

        // Se pintó con A todavía visible (nunca con la sesión ya cerrada) y el cierre publicó `SignedOut` después.
        assertEquals(listOf<Boolean?>(true), duringClear)
        assertEquals(listOf<SessionState>(SessionState.SignedIn("user-1", "e0")), rig.sessionAtShow)
        assertEquals(SessionState.SignedOut, rig.store.state.value)

        // La limpieza que acompaña al cierre lo retira, y un aviso tardío de A ya no se pinta.
        runBlocking { rig.presenter.closeAccount { } }
        assertTrue(rig.notifications.visible.isEmpty())
        assertFalse(runBlocking { rig.presenter.onPush(payload(install)) })
        assertEquals(1, rig.notifications.shows.size)
    }

    private companion object {
        const val WAIT_SECONDS = 20L
        const val HOLD_MS = 400L
        const val POLL_MS = 5L
        const val JOIN_MS = 20_000L
    }
}
