package com.tindivo.customer.push

import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.UUID

/** Una identidad cuyo cierre puede fallar (el disco no deja escribir) y cuya lectura puede quedar colgada. */
class FailingCloseInstallations(
    private val inner: PushInstallationStore,
) : PushInstallationStore by inner {
    var failClose = false
    var hangCurrent = false
    val hang = CompletableDeferred<Unit>()

    override suspend fun beginSignOut(accountId: String?): PendingCleanup? {
        if (failClose) throw IOException("disco lleno")
        return inner.beginSignOut(accountId)
    }

    override suspend fun current(): PushInstallation? {
        if (hangCurrent) hang.await()
        return inner.current()
    }
}

/** La identidad de los avisos atada a la entrada de sesión (PS202-001 ter) y el tope de la lectura de emergencia (PS202-002 bis). */
@OptIn(ExperimentalCoroutinesApi::class)
class PushEntryBindingTest {
    private val devices = FakePushDevices()
    private val prefs = MemoryPrefsStore()

    private fun TestScope.registrar(
        session: FakeSessionStore,
        rig: PresenterRig,
        tokens: FakePushTokens = FakePushTokens(),
    ): PushRegistrar =
        PushRegistrar(
            sessionStore = session,
            installations = rig.installations,
            tokens = tokens,
            access = FakeNotificationAccess(granted = true),
            devices = devices,
            description = TestDevice,
            presenter = rig.presenter,
            scope = CoroutineScope(backgroundScope.coroutineContext + UnconfinedTestDispatcher(testScheduler)),
            prefs = prefs,
        )

    private fun payload(install: String?) =
        NativePushPayload("OrderStatusChanged", "OrderStatusChanged-AB2C3D4E", "T", "B", "/pedido/AB2C3D4E", install)

    private fun puts() = devices.calls.filter { it.method == "PUT" }

    private fun newDisk() = DataStorePushInstallationStore(MemoryDataStore(PushInstallationSnapshot()))

    @Test
    fun `PS202-001 ter tras fallar la liberacion de A, reentrar A y reiniciar, el aviso viejo no se pinta`() =
        runTest {
            // El almacén de la instalación sobrevive al proceso (es el archivo en disco).
            val disk = newDisk()
            val failing = FailingCloseInstallations(disk)
            val session1 = FakeSessionStore(SessionState.SignedIn("A", "e1"))
            val rig1 = PresenterRig(session1, installations = failing, prefs = prefs)
            val registrar1 = registrar(session1, rig1).also { it.start() }
            val i0 = puts().single().installId.toString()
            assertEquals(PushInstallation(i0, "A", "e1"), disk.current())

            // La liberación de A falla (el disco no deja cerrar) y A vuelve a entrar con otra entrada de sesión.
            failing.failClose = true
            registrar1.beforeSignOut("A")
            session1.switchToSignedOut()
            session1.switchTo("A", "e2")
            runCurrent()
            assertEquals("la instalación sigue atada a A", "A", disk.current()?.accountId)
            assertEquals(i0, disk.current()?.installId)

            // El proceso muere: todo se recrea desde cero sobre el mismo disco; la sesión se restaura con generación 0.
            val session2 = FakeSessionStore(SessionState.SignedIn("A", "e2"))
            val rig2 = PresenterRig(session2, installations = disk, prefs = prefs)
            assertFalse("antes de arrancar el registrador", rig2.presenter.onPush(payload(i0)))
            registrar(session2, rig2).start()
            runCurrent()
            assertFalse("después de arrancarlo", rig2.presenter.onPush(payload(i0)))

            val current = disk.current()
            assertNotEquals(i0, current?.installId)
            assertEquals("A", current?.accountId)
            assertEquals("e2", current?.entry)
            assertTrue(rig2.presenter.onPush(payload(current?.installId)))
        }

    @Test
    fun `PS202-001 ter con la entry nula en la instalacion, la sesion y la restaurada, el aviso viejo no se pinta`() =
        runTest {
            val disk = newDisk()
            val failing = FailingCloseInstallations(disk)
            val session1 = FakeSessionStore(SessionState.SignedIn("A", null))
            val rig1 = PresenterRig(session1, installations = failing, prefs = prefs)
            val registrar1 = registrar(session1, rig1).also { it.start() }
            val i0 = puts().single().installId.toString()
            assertEquals(PushInstallation(i0, "A", null), disk.current())
            // bindTo solo elige qué installId conservar dentro de la cuenta: con null == null lo conserva;
            // quién ve el aviso lo decide belongsTo.
            assertEquals(i0, disk.bindTo("A", null).installId.toString())

            // La liberación de A falla y A reentra, otra vez sin entry.
            failing.failClose = true
            registrar1.beforeSignOut("A")
            session1.switchToSignedOut()
            session1.switchTo("A", null)
            runCurrent()
            assertEquals("la instalación sigue atada a A", "A", disk.current()?.accountId)
            assertEquals(i0, disk.current()?.installId)

            // El proceso muere; la sesión se restaura, de nuevo sin entry.
            val session2 = FakeSessionStore(SessionState.SignedIn("A", null))
            val rig2 = PresenterRig(session2, installations = disk, prefs = prefs)
            assertFalse("antes de arrancar el registrador", rig2.presenter.onPush(payload(i0)))
            registrar(session2, rig2).start()
            runCurrent()
            assertFalse("después de arrancarlo", rig2.presenter.onPush(payload(i0)))
            assertFalse("sin entry no hay continuidad", rig2.presenter.onPush(payload(disk.current()?.installId)))
        }

    @Test
    fun `una instalacion sin cuenta se conserva, con claim o sin el`() =
        runTest {
            val id = UUID.randomUUID()
            val snapshot = PushInstallationSnapshot(installation = PushInstallation(id.toString(), null))
            val withoutClaim = DataStorePushInstallationStore(MemoryDataStore(snapshot))
            assertEquals(PushBinding(id, replacedOther = false), withoutClaim.bindTo("A", null))
            assertTrue(withoutClaim.pending().isEmpty())

            val withClaim = DataStorePushInstallationStore(MemoryDataStore(snapshot))
            assertEquals(PushBinding(id, replacedOther = false), withClaim.bindTo("A", "e1"))
            assertTrue(withClaim.pending().isEmpty())
        }

    @Test
    fun `con el mismo claim la instalacion no rota ni deja pendientes`() =
        runTest {
            val store = newDisk()
            val first = store.bindTo("A", "e1")
            val again = store.bindTo("A", "e1")
            assertEquals(PushBinding(first.installId, replacedOther = false), again)
            assertTrue(store.pending().isEmpty())
        }

    @Test
    fun `las limpiezas pendientes tienen tope y se descartan las mas viejas`() =
        runTest {
            val store = newDisk()
            val ids = (0..MAX_PENDING_CLEANUPS + 4).map { store.bindTo("A", "e$it").installId.toString() }
            val pending = store.pending().map { it.installId }
            assertEquals(MAX_PENDING_CLEANUPS, pending.size)
            // Se reemplazaron todos menos el último: quedan los MAX más recientes de esos.
            assertEquals(ids.dropLast(1).takeLast(MAX_PENDING_CLEANUPS), pending)
        }

    @Test
    fun `reiniciar muchas veces sin claim con la baja fallando no acumula limpiezas sin tope`() =
        runTest {
            val disk = newDisk()
            // La baja falla siempre: nunca se agota la cola de fallos.
            repeat(1_000) { devices.unregisterResults += FakePushDevices.NO_NETWORK }
            repeat(MAX_PENDING_CLEANUPS + 5) {
                val session = FakeSessionStore(SessionState.SignedIn("A", null))
                val rig = PresenterRig(session, installations = disk, prefs = prefs)
                registrar(session, rig).start()
                runCurrent()
            }
            assertTrue(disk.pending().size <= MAX_PENDING_CLEANUPS)
        }

    @Test
    fun `un refresco con la misma entry no rota la instalacion`() =
        runTest {
            val session = FakeSessionStore(SessionState.SignedIn("A", "e1"))
            val rig = PresenterRig(session, prefs = prefs)
            val registrar = registrar(session, rig).also { it.start() }
            val first = puts().single().installId

            session.republish("A", "e1")
            registrar.refresh()
            runCurrent()

            assertTrue(puts().all { it.installId == first })
            assertEquals(PushInstallation(first.toString(), "A", "e1"), rig.installations.current())
            assertTrue(rig.presenter.onPush(payload(first.toString())))
        }

    @Test
    fun `una entrada nueva de la misma cuenta rota la instalacion`() =
        runTest {
            val session = FakeSessionStore(SessionState.SignedIn("A", "e1"))
            val rig = PresenterRig(session, prefs = prefs)
            registrar(session, rig).start()
            val first = puts().single().installId.toString()

            session.switchToSignedOut()
            session.switchTo("A", "e2")
            runCurrent()

            val current = rig.installations.current()
            assertNotEquals(first, current?.installId)
            assertEquals("e2", current?.entry)
            assertFalse(rig.presenter.onPush(payload(first)))
            assertTrue(rig.presenter.onPush(payload(current?.installId)))
        }

    @Test
    fun `bindTo conserva el installId solo con la misma cuenta y la misma entry`() =
        runTest {
            val store = newDisk()
            val first = store.bindTo("A", "e1")
            assertEquals(first.installId, store.bindTo("A", "e1").installId)

            val rotated = store.bindTo("A", "e2")
            assertNotEquals(first.installId, rotated.installId)
            assertTrue(rotated.replacedOther)
            assertEquals(PushInstallation(rotated.installId.toString(), "A", "e2"), store.current())
            // La baja del installId anterior queda anotada.
            assertTrue(store.pending().any { it.installId == first.installId.toString() && it.accountId == "A" })

            // null == null cuenta como igual (bindTo solo elige qué installId conservar); null contra no-null, no.
            val nullEntry = store.bindTo("A", null)
            assertNotEquals(rotated.installId, nullEntry.installId)
            assertEquals(nullEntry.installId, store.bindTo("A", null).installId)
            assertNotEquals(nullEntry.installId, store.bindTo("A", "e1").installId)
        }

    @Test
    fun `una instalacion guardada sin entry se lee igual que antes`() =
        runTest {
            val old = """{"version":1,"installation":{"installId":"i","accountId":"A"},"pending":[]}"""
            val read = PushInstallationSerializer.readFrom(old.byteInputStream())
            assertEquals(PushInstallation("i", "A", null), read.installation)
        }

    @Test
    fun `belongsTo exige la misma cuenta y una entry no nula e igual`() {
        val e1 = SessionState.SignedIn("A", "e1")
        val sinEntry = SessionState.SignedIn("A")
        assertTrue(PushInstallation("i", "A", "e1").belongsTo(e1))
        assertFalse("sin entry nunca es de esta sesión", PushInstallation("i", "A", null).belongsTo(sinEntry))
        assertFalse(PushInstallation("i", "A", "e1").belongsTo(sinEntry))
        assertFalse(PushInstallation("i", "A", null).belongsTo(e1))
        assertFalse(PushInstallation("i", "A", "e2").belongsTo(e1))
        assertFalse(PushInstallation("i", "B", "e1").belongsTo(e1))
        assertFalse(PushInstallation("i", null, null).belongsTo(sinEntry))
    }

    // Falla cerrada: instalación con entry y sesión con entry nula (o ilegible) = ajena; el registrador rota.
    @Test
    fun `instalacion con entry y sesion sin entry no pinta y el registrador rota`() =
        runTest {
            val session = FakeSessionStore(SessionState.SignedIn("A"))
            val rig = PresenterRig(session, prefs = prefs)
            val old =
                rig.installations
                    .bindTo("A", "e1")
                    .installId
                    .toString()
            assertFalse(rig.presenter.onPush(payload(old)))

            registrar(session, rig).start()
            runCurrent()

            val current = rig.installations.current()
            assertNotEquals(old, current?.installId)
            assertEquals("A", current?.accountId)
            assertEquals(null, current?.entry)
            assertFalse(rig.presenter.onPush(payload(old)))
            assertFalse("sin entry en la sesión no hay continuidad", rig.presenter.onPush(payload(current?.installId)))
        }

    @Test
    fun `instalacion sin entry y sesion con entry no pinta y el registrador rota`() =
        runTest {
            val session = FakeSessionStore(SessionState.SignedIn("A", "e1"))
            val rig = PresenterRig(session, prefs = prefs)
            val old =
                rig.installations
                    .bindTo("A", null)
                    .installId
                    .toString()
            assertFalse(rig.presenter.onPush(payload(old)))

            registrar(session, rig).start()
            runCurrent()

            val current = rig.installations.current()
            assertNotEquals(old, current?.installId)
            assertEquals("e1", current?.entry)
            assertFalse(rig.presenter.onPush(payload(old)))
            assertTrue(rig.presenter.onPush(payload(current?.installId)))
        }

    @Test
    fun `sin entry en ninguno de los dos no pinta (falla cerrada)`() =
        runTest {
            val session = FakeSessionStore(SessionState.SignedIn("A"))
            val rig = PresenterRig(session, prefs = prefs)
            val id =
                rig.installations
                    .bindTo("A", null)
                    .installId
                    .toString()
            assertFalse(rig.presenter.onPush(payload(id)))
            assertTrue(rig.notifications.shows.isEmpty())
        }

    // PS202-002 bis: una lectura de la instalación que no responde tras fallar el cierre no deja la sesión abierta.
    @Test
    fun `PS202-002 bis una lectura colgada tras fallar el cierre no deja la sesion abierta ni borra el token`() =
        runTest {
            val failing = FailingCloseInstallations(newDisk())
            val session = FakeSessionStore(SessionState.SignedIn("A", "e1"))
            val rig = PresenterRig(session, installations = failing, prefs = prefs)
            val tokens = FakePushTokens()
            val registrar = registrar(session, rig, tokens)
            failing.bindTo("A", "e1")
            // Armado: el cierre falla y la lectura de la instalación queda colgada.
            failing.failClose = true
            failing.hangCurrent = true

            val closing = launch { registrar.beforeSignOut("A") }
            advanceTimeBy(30_000)
            runCurrent()
            val bounded = closing.isCompleted
            // Sin tope el cierre (NonCancellable) quedaría colgado: se suelta la puerta y la aserción falla limpia.
            if (!bounded) {
                failing.hang.complete(Unit)
                closing.join()
            }
            assertTrue("la lectura de emergencia tiene tope", bounded)
            assertEquals("el token no se borra si no se pudo comprobar", 0, tokens.deletes)
        }

    @Test
    fun `PS202-002 bis con otra cuenta viva el cierre fallido no borra su token`() =
        runTest {
            val failing = FailingCloseInstallations(newDisk())
            val session = FakeSessionStore(SessionState.SignedIn("B", "eb"))
            val rig = PresenterRig(session, installations = failing, prefs = prefs)
            val tokens = FakePushTokens()
            val registrar = registrar(session, rig, tokens)
            failing.failClose = true
            failing.hangCurrent = true

            val closing = launch { registrar.beforeSignOut("A") }
            advanceTimeBy(30_000)
            runCurrent()
            val bounded = closing.isCompleted
            if (!bounded) {
                failing.hang.complete(Unit)
                closing.join()
            }
            assertTrue("el cierre tiene tope", bounded)
            assertEquals(0, tokens.deletes)
        }

    // Revisión ajena RV-R3-1: apagar los avisos con una instalación de la MISMA cuenta pero de otra entrada (la rotación
    // falló y el proceso reinició) igual la da de baja en el servidor; la intención de baja no se pierde.
    @Test
    fun `apagar da de baja la instalacion de la misma cuenta aunque sea de otra entrada`() =
        runTest {
            val session = FakeSessionStore(SessionState.SignedIn("A", "e2"))
            val rig = PresenterRig(session, prefs = prefs)
            val old = rig.installations.bindTo("A", "e1").installId
            val registrar = registrar(session, rig)

            registrar.optOut()
            runCurrent()

            assertEquals(listOf(PushCall("DELETE", old, "A")), devices.calls.filter { it.method == "DELETE" })
            assertFalse(prefs.flow.value.unregisterPending)
        }
}
