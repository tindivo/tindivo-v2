package com.tindivo.customer.feature.phone

import com.tindivo.core.network.BearerAuthInterceptor
import com.tindivo.core.network.ClientInfo
import com.tindivo.core.network.PhoneRepository
import com.tindivo.core.network.RetryInterceptor
import com.tindivo.core.network.SystemRepository
import com.tindivo.core.network.createOkHttpClient
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.feature.SheetClose
import com.tindivo.customer.feature.checkout.ControlledIo
import com.tindivo.customer.feature.checkout.HeldIo
import com.tindivo.customer.feature.checkout.sessionJwt
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.session.GatedTokens
import com.tindivo.customer.session.SessionState
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.coroutines.CoroutineContext

/** Un reloj que la prueba mueve a mano. */
private class MutableClock(
    var now: Instant,
) : Clock() {
    override fun getZone(): ZoneId = ZoneOffset.UTC

    override fun withZone(zone: ZoneId): Clock = this

    override fun instant(): Instant = now
}

@OptIn(ExperimentalCoroutinesApi::class)
class PhoneVerifyViewModelTest {
    private val server = MockWebServer()
    private val dispatcher = UnconfinedTestDispatcher()
    private val store = FakeSessionStore()
    private val tokens = GatedTokens(sessionJwt("user-1"))
    private val clock = MutableClock(Instant.parse("2026-10-30T15:00:00Z"))
    private lateinit var baseUrl: String
    private lateinit var configService: ConfigService

    // Los `io` en hilos reales de esta prueba: el `@After` espera su trabajo en vuelo antes de retirar el Main.
    private val ios = mutableListOf<ControlledIo>()

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        server.start()
        baseUrl = server.url("/api/v1").toString().trimEnd('/')
        configService =
            ConfigService(SystemRepository(baseUrl, client(), dispatcher), "0.1.0", CoroutineScope(dispatcher))
    }

    @After
    fun tearDown() {
        try {
            server.close()
            // Un bloque de `io` que termine después de resetMain reanudaría sobre un Main que ya no existe, y esa
            // excepción (CoroutinesInternalError) se le cuelga a la siguiente prueba.
            ios.forEach { it.awaitIdle() }
        } finally {
            Dispatchers.resetMain()
        }
    }

    // Un `io` en hilos reales cuyo trabajo en vuelo la prueba puede esperar (como el de las pruebas de Checkout).
    private fun realIo() =
        ControlledIo(dispatcher).also {
            it.controlled = true
            ios += it
        }

    // El cliente real con el autenticador real: cada llamada del celular va atada a la cuenta (`boundTo`).
    private fun client() =
        createOkHttpClient(
            ClientInfo("customer", "0.1.0", "1"),
            retry = RetryInterceptor(sleeper = { _, _ -> }),
            auth = BearerAuthInterceptor(server.url("/"), tokens),
        )

    private fun viewModel(io: CoroutineDispatcher = dispatcher) =
        PhoneVerifyViewModel(PhoneRepository(baseUrl, client(), io), store, configService, clock)

    private fun response(
        code: Int,
        body: String,
        delayMillis: Long = 0,
    ) = MockResponse
        .Builder()
        .code(code)
        .addHeader("Content-Type", if (code == 200) "application/json" else "application/problem+json")
        .apply { if (delayMillis > 0) bodyDelay(delayMillis, TimeUnit.MILLISECONDS) }
        .body(body)
        .build()

    /** Llega al paso del código con el número 987654321. */
    private fun PhoneVerifyViewModel.toCodeStep() {
        server.enqueue(response(200, SENT))
        onPhoneChanged("987654321")
        sendCode()
    }

    @Test
    fun `camino feliz manda el numero, luego el codigo y termina verificado`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            assertEquals(PhoneStep.Code, viewModel.state.value.step)

            server.enqueue(response(200, VERIFIED))
            viewModel.onCodeChanged("123456")
            viewModel.verify()

            assertEquals(PhoneStep.Done, viewModel.state.value.step)
            assertEquals("+51987654321", viewModel.state.value.verifiedPhone)
            assertEquals("""{"phone":"987654321"}""", server.takeRequest().body?.utf8())
            assertEquals("""{"phone":"987654321","code":"123456"}""", server.takeRequest().body?.utf8())
        }

    @Test
    fun `send-code con verified true va directo al exito sin pedir codigo`() =
        runTest {
            server.enqueue(response(200, """{"data":{"sent":true,"channel":"dev","verified":true}}"""))
            val viewModel = viewModel()

            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()

            assertEquals(PhoneStep.Done, viewModel.state.value.step)
            assertEquals("+51987654321", viewModel.state.value.verifiedPhone)
            assertEquals(1, server.requestCount)
        }

    @Test
    fun `un numero que no empieza por 9 o corto no sale a la red`() =
        runTest {
            val viewModel = viewModel()

            viewModel.onPhoneChanged("812345678")
            viewModel.sendCode()
            assertEquals(PhoneError.InvalidNumber, viewModel.state.value.error)

            viewModel.onPhoneChanged("9876")
            viewModel.sendCode()
            assertEquals(PhoneError.InvalidNumber, viewModel.state.value.error)
            assertEquals(0, server.requestCount)
        }

    @Test
    fun `un numero pegado con +51 y espacios queda en los 9 digitos`() =
        runTest {
            val viewModel = viewModel()

            viewModel.onPhoneChanged("+51 987 654 321")

            assertEquals("987654321", viewModel.state.value.phone)
        }

    @Test
    fun `un codigo de menos de 6 digitos no sale a la red`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()

            viewModel.onCodeChanged("12a3")
            viewModel.verify()

            assertEquals("123", viewModel.state.value.code)
            assertEquals(PhoneError.InvalidCode, viewModel.state.value.error)
            assertEquals(1, server.requestCount)
        }

    @Test
    fun `codigo incorrecto es un 409 sin transfer y muestra su detail`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(409, CONFLICT_PLAIN))

            viewModel.onCodeChanged("000000")
            viewModel.verify()

            val state = viewModel.state.value
            assertEquals(PhoneStep.Code, state.step)
            assertEquals(PhoneError.Server("El código ya no sirve. Pide uno nuevo."), state.error)
            assertNull(state.transfer)
        }

    @Test
    fun `CA-AUT-P8 el sexto digito verifica solo y con menos de seis no sale nada`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(200, VERIFIED))

            viewModel.onCodeTyped("12345")
            assertEquals(1, server.requestCount)
            assertEquals(PhoneStep.Code, viewModel.state.value.step)

            viewModel.onCodeTyped("123456")

            assertEquals(PhoneStep.Done, viewModel.state.value.step)
            assertEquals(2, server.requestCount)
        }

    @Test
    fun `un codigo de seis digitos pegado con espacios verifica solo`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(200, VERIFIED))

            viewModel.onCodeTyped("123 456")

            assertEquals(PhoneStep.Done, viewModel.state.value.step)
            server.takeRequest()
            assertEquals("""{"phone":"987654321","code":"123456"}""", server.takeRequest().body?.utf8())
        }

    @Test
    fun `CA-AUT-09 el texto que la app reconoce es el del vector compartido con el servidor`() {
        val vector =
            requireNotNull(javaClass.getResourceAsStream("/fixtures/vectores/celular-otra-cuenta.json")) {
                "falta el recurso fixtures/vectores/celular-otra-cuenta.json"
            }.bufferedReader().readText()
        assertTrue(vector.contains("\"detail\": \"$OTHER_ACCOUNT_DETAIL\""))
    }

    @Test
    fun `CA-AUT-P8 repetir el mismo codigo de seis digitos tras un fallo no vuelve a verificar`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(409, CONFLICT_PLAIN))

            viewModel.onCodeTyped("123456")
            assertEquals(2, server.requestCount)
            viewModel.onCodeTyped("123456")

            assertEquals(2, server.requestCount)
        }

    @Test
    fun `CA-AUT-09 un celular de otra cuenta sin traslado da el aviso de soporte y no ofrece trasladar`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(409, CONFLICT_OTHER_ACCOUNT))

            viewModel.onCodeTyped("123456")

            val state = viewModel.state.value
            assertEquals(PhoneError.OtherAccount, state.error)
            assertNull(state.transfer)
        }

    @Test
    fun `un 429 al enviar muestra el detail del servidor`() =
        runTest {
            server.enqueue(response(429, RATE_LIMITED))
            val viewModel = viewModel()

            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()

            assertEquals(PhoneError.Server("Ya pediste 3 códigos hoy. Inténtalo mañana."), viewModel.state.value.error)
            assertEquals(PhoneStep.Number, viewModel.state.value.step)
        }

    @Test
    fun `un 422 muestra el mensaje del campo`() =
        runTest {
            server.enqueue(response(422, VALIDATION))
            val viewModel = viewModel()

            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()

            assertEquals(PhoneError.Server("Número de celular inválido"), viewModel.state.value.error)
        }

    @Test
    fun `un 500 muestra el error generico y no se reintenta`() =
        runTest {
            server.enqueue(response(500, INTERNAL))
            server.enqueue(response(200, SENT))
            val viewModel = viewModel()

            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()

            assertEquals(PhoneError.Generic, viewModel.state.value.error)
            assertEquals(1, server.requestCount)
        }

    @Test
    fun `traslado confirmado manda el challengeId y termina verificado`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(409, CONFLICT_TRANSFER))
            viewModel.onCodeChanged("123456")
            viewModel.verify()
            assertNotNull(viewModel.state.value.transfer)
            assertNull(viewModel.state.value.error)

            server.enqueue(response(200, TRANSFERRED))
            viewModel.confirmTransfer()

            assertEquals(PhoneStep.Done, viewModel.state.value.step)
            assertNull(viewModel.state.value.transfer)
            server.takeRequest()
            server.takeRequest()
            val transfer = server.takeRequest()
            assertEquals("/api/v1/customer/phone/transfer", transfer.url.encodedPath)
            assertEquals("""{"challengeId":"$CHALLENGE"}""", transfer.body?.utf8())
        }

    @Test
    fun `cancelar el traslado no llama y olvida el permiso y el codigo`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(409, CONFLICT_TRANSFER))
            viewModel.onCodeChanged("123456")
            viewModel.verify()

            viewModel.dismissTransfer()
            viewModel.confirmTransfer()

            assertNull(viewModel.state.value.transfer)
            assertEquals("", viewModel.state.value.code)
            assertEquals(2, server.requestCount)
        }

    @Test
    fun `un challengeId vencido segun el reloj no se envia`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(409, CONFLICT_TRANSFER))
            viewModel.onCodeChanged("123456")
            viewModel.verify()

            clock.now = Instant.parse("2026-10-30T15:11:00Z")
            viewModel.confirmTransfer()

            assertNull(viewModel.state.value.transfer)
            assertEquals(PhoneError.ChallengeExpired, viewModel.state.value.error)
            assertEquals(2, server.requestCount)
        }

    @Test
    fun `un 409 al trasladar muestra su detail`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(409, CONFLICT_TRANSFER))
            viewModel.onCodeChanged("123456")
            viewModel.verify()

            server.enqueue(response(409, CONFLICT_PLAIN))
            viewModel.confirmTransfer()

            assertEquals(PhoneError.Server("El código ya no sirve. Pide uno nuevo."), viewModel.state.value.error)
            assertNull(viewModel.state.value.transfer)
        }

    @Test
    fun `dos toques en enviar hacen una sola llamada`() =
        runTest {
            server.enqueue(response(200, SENT, delayMillis = 300))
            val viewModel = viewModel(realIo())

            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()
            viewModel.sendCode()
            viewModel.state.first { !it.sending }

            assertEquals(1, server.requestCount)
            assertEquals(PhoneStep.Code, viewModel.state.value.step)
        }

    @Test
    fun `al cerrar la sesion a mitad se borra el estado y no hay mas llamadas`() =
        runTest {
            val viewModel = viewModel(realIo())
            server.enqueue(response(200, SENT))
            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()
            viewModel.state.first { !it.sending }
            server.enqueue(response(200, VERIFIED, delayMillis = 300))
            viewModel.onCodeChanged("123456")
            viewModel.verify()

            store.signOut()

            assertEquals(PhoneUiState(loggedOut = true), viewModel.state.value)
            val before = server.requestCount
            viewModel.verify()
            viewModel.sendCode()
            viewModel.confirmTransfer()
            assertEquals(before, server.requestCount)
            assertEquals(PhoneUiState(loggedOut = true), viewModel.state.value)
        }

    @Test
    fun `cerrada la sesion desde el paso del codigo ninguna accion cambia el estado ni sale a la red`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            viewModel.onCodeChanged("123456")

            store.signOut()

            val closed = PhoneUiState(loggedOut = true)
            assertEquals(closed, viewModel.state.value)
            val before = server.requestCount
            viewModel.changeNumber()
            viewModel.onPhoneChanged("912345678")
            viewModel.onCodeChanged("654321")
            viewModel.sendCode()
            clock.now = Instant.parse("2026-10-30T15:05:00Z")
            viewModel.resend()
            viewModel.verify()
            viewModel.confirmTransfer()
            viewModel.dismissTransfer()
            assertEquals(closed, viewModel.state.value)
            assertEquals(before, server.requestCount)
        }

    @Test
    fun `el cambio directo de cuenta cierra igual y no se reabre`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()

            store.signInUserId = "user-2"
            store.signInWithGoogle("token", "nonce", termsPending = false)

            val closed = PhoneUiState(loggedOut = true)
            assertEquals(closed, viewModel.state.value)
            val before = server.requestCount
            viewModel.changeNumber()
            viewModel.onPhoneChanged("912345678")
            viewModel.sendCode()
            assertEquals(closed, viewModel.state.value)
            assertEquals(before, server.requestCount)
        }

    @Test
    fun `una respuesta que llega tras cerrar la sesion no se publica`() =
        runTest {
            server.enqueue(response(200, SENT, delayMillis = 300))
            val viewModel = viewModel(realIo())

            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()
            store.signOut()

            assertEquals(PhoneUiState(loggedOut = true), viewModel.state.value)
            ios.forEach { it.awaitIdle() }
            assertEquals(PhoneUiState(loggedOut = true), viewModel.state.value)
            // La llamada pudo no haber salido aún cuando se cerró la sesión; nunca sale más de una.
            assertTrue(server.requestCount <= 1)
        }

    @Test
    fun `al cerrar la hoja no quedan el numero, el codigo ni el permiso de traslado`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(409, CONFLICT_TRANSFER))
            viewModel.onCodeChanged("123456")
            viewModel.verify()
            assertNotNull(viewModel.state.value.transfer)

            viewModel.discardInput()

            val state = viewModel.state.value
            assertEquals(PhoneUiState(), state)
            assertEquals("", state.phone)
            assertEquals("", state.code)
            assertNull(state.transfer)
            assertNull(state.verifiedPhone)
            assertEquals(0, store.signOutCalls)
            assertEquals(2, server.requestCount)
        }

    @Test
    fun `al cerrar la hoja ya verificada no queda el numero verificado`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(200, VERIFIED))
            viewModel.onCodeChanged("123456")
            viewModel.verify()
            assertEquals(PhoneStep.Done, viewModel.state.value.step)

            viewModel.discardInput()

            assertEquals(PhoneUiState(), viewModel.state.value)
        }

    @Test
    fun `un verify en vuelo cancelado al cerrar la hoja no publica nada despues`() =
        runTest {
            val viewModel = viewModel(realIo())
            server.enqueue(response(200, SENT))
            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()
            viewModel.state.first { !it.sending }
            server.enqueue(response(200, VERIFIED, delayMillis = 300))
            viewModel.onCodeChanged("123456")
            viewModel.verify()
            assertTrue(viewModel.state.value.sending)

            viewModel.discardInput()

            assertEquals(PhoneUiState(), viewModel.state.value)
            ios.forEach { it.awaitIdle() }
            assertEquals(PhoneUiState(), viewModel.state.value)
            assertEquals(0, store.signOutCalls)
            // No es un cierre de sesión: la instancia sigue aceptando lo que se escriba.
            viewModel.onPhoneChanged("912345678")
            assertEquals("912345678", viewModel.state.value.phone)
        }

    @Test
    fun `cerrar la hoja con la sesion cerrada no reabre nada`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            store.signOut()

            viewModel.discardInput()

            assertEquals(PhoneUiState(loggedOut = true), viewModel.state.value)
        }

    @Test
    fun `un 401 cierra la sesion`() =
        runTest {
            server.enqueue(response(401, UNAUTHORIZED))
            val viewModel = viewModel()

            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()

            assertEquals(1, store.signOutCalls)
            assertEquals(PhoneUiState(loggedOut = true), viewModel.state.value)
        }

    @Test
    fun `un segundo enviar desde el paso del codigo no sale a la red antes de los 60 segundos`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            assertEquals(1, server.requestCount)

            server.enqueue(response(200, SENT))
            viewModel.sendCode()

            assertEquals(1, server.requestCount)
            assertEquals(PhoneStep.Code, viewModel.state.value.step)
        }

    @Test
    fun `reenviar no se habilita antes de 60 segundos`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(200, SENT))

            clock.now = Instant.parse("2026-10-30T15:00:59Z")
            viewModel.resend()
            assertEquals(1, server.requestCount)

            clock.now = Instant.parse("2026-10-30T15:01:00Z")
            viewModel.resend()
            assertEquals(2, server.requestCount)
            assertEquals(PhoneStep.Code, viewModel.state.value.step)
        }

    @Test
    fun `cambiar de numero vuelve al paso del numero y borra el codigo`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            viewModel.onCodeChanged("123456")

            viewModel.changeNumber()

            assertEquals(PhoneStep.Number, viewModel.state.value.step)
            assertEquals("", viewModel.state.value.code)
            assertEquals("987654321", viewModel.state.value.phone)
        }

    // CAX-005: la hoja del checkout decide cerrarse con el estado del ViewModel en ese momento, no con el de la última
    // recomposición. Con un envío que empezó durante la animación, no se cierra y el resultado llega.

    @Test
    fun `con un envio en curso la hoja del checkout no se cierra y el codigo llega`() =
        runTest {
            server.enqueue(response(200, SENT))
            HeldIo().use { io ->
                val viewModel = viewModel(io = io.dispatcher)
                viewModel.onPhoneChanged("987654321")
                io.hold()
                viewModel.sendCode()
                assertTrue(viewModel.state.value.sending)

                assertEquals(SheetClose.Busy, viewModel.closeIfIdle())
                io.release()

                assertEquals(PhoneStep.Code, viewModel.state.first { !it.sending }.step)
                assertEquals(1, server.requestCount)
            }
        }

    @Test
    fun `cerrada la hoja con la pantalla libre un toque tardio en verificar o reenviar no sale a la red`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            viewModel.onCodeChanged("123456")
            clock.now = clock.now.plusSeconds(61)

            assertEquals(SheetClose.Close(null), viewModel.closeIfIdle())
            viewModel.verify()
            viewModel.resend()

            assertEquals(1, server.requestCount)
            assertFalse(viewModel.state.value.sending)
        }

    // CAX-005, entrega: el celular verificado sale una sola vez, por el efecto o por el cierre de la hoja.

    @Test
    fun `una verificacion terminada que el efecto aun no entrego sale con el cierre y despues ya no sale`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(200, VERIFIED))
            viewModel.onCodeChanged("123456")
            viewModel.verify()
            assertEquals(PhoneStep.Done, viewModel.state.value.step)
            assertFalse(viewModel.state.value.sending)

            assertEquals(SheetClose.Close(PhoneVerified), viewModel.closeIfIdle())
            assertNull(viewModel.takeResult())
            assertEquals(SheetClose.Close(null), viewModel.closeIfIdle())
        }

    @Test
    fun `si el efecto entrego primero la verificacion el cierre ya no la entrega`() =
        runTest {
            server.enqueue(response(200, """{"data":{"sent":true,"channel":"dev","verified":true}}"""))
            val viewModel = viewModel()
            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()
            assertEquals(PhoneStep.Done, viewModel.state.value.step)

            assertEquals(PhoneVerified, viewModel.takeResult())
            assertNull(viewModel.takeResult())
            assertEquals(SheetClose.Close(null), viewModel.closeIfIdle())
        }

    @Test
    fun `sin verificar no hay nada que entregar y con la sesion cerrada tampoco`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            assertNull(viewModel.takeResult())

            store.signOut()
            assertTrue(viewModel.state.value.loggedOut)
            assertNull(viewModel.takeResult())
        }

    // CAX-005, entrega por el efecto: la hoja aplica el celular y se retira sin pasar por closeIfIdle. Lo que llegue en
    // ese intervalo ya no sale a la red. Hay una respuesta para una llamada de más: si saliera, se contaría.

    @Test
    fun `entregada la verificacion por el efecto un toque tardio en verificar, reenviar o enviar no sale a la red`() =
        runTest {
            val viewModel = viewModel()
            viewModel.toCodeStep()
            server.enqueue(response(200, VERIFIED))
            viewModel.onCodeChanged("123456")
            viewModel.verify()
            assertEquals(PhoneStep.Done, viewModel.state.value.step)
            assertEquals(2, server.requestCount)
            server.enqueue(response(200, SENT))

            assertEquals(PhoneVerified, viewModel.takeResult())
            clock.now = clock.now.plusSeconds(61)
            viewModel.verify()
            viewModel.resend()
            // Desde el paso del número, «Enviar código» volvería a pedir uno.
            viewModel.changeNumber()
            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()

            assertEquals(2, server.requestCount)
            assertFalse(viewModel.state.value.sending)
            assertEquals(PhoneStep.Number, viewModel.state.value.step)
            assertNull(viewModel.takeResult())
        }

    @Test
    fun `la cuenta cambia a mitad de la peticion, el resultado tardio se descarta`() {
        val main = StandardTestDispatcher()
        Dispatchers.setMain(main)
        runTest(main) {
            server.enqueue(response(200, SENT))
            val io = AwaitableIo(realIo())
            val viewModel = viewModel(io)
            runCurrent()
            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()
            runCurrent()
            io.awaitDone()
            val seen = mutableListOf<PhoneUiState>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { viewModel.state.collect { seen += it } }

            // La respuesta ya llego y su reanudacion espera en Main: la sesion pasa a otra cuenta antes que el colector.
            store.switchTo("user-2")
            runCurrent()

            assertTrue(seen.toString(), seen.none { it.step == PhoneStep.Code })
            assertEquals(PhoneUiState(loggedOut = true), viewModel.state.value)
            assertEquals(1, server.requestCount)
        }
    }

    @Test
    fun `la cuenta cambia a mitad de la peticion, un 401 tardio no cierra la sesion de la cuenta nueva`() {
        val main = StandardTestDispatcher()
        Dispatchers.setMain(main)
        runTest(main) {
            server.enqueue(response(401, UNAUTHORIZED))
            val io = AwaitableIo(realIo())
            val viewModel = viewModel(io)
            runCurrent()
            viewModel.onPhoneChanged("987654321")
            viewModel.sendCode()
            runCurrent()
            io.awaitDone()

            store.switchTo("user-2")
            runCurrent()

            assertEquals(0, store.signOutCalls)
            assertEquals(SessionState.SignedIn("user-2"), store.state.value)
            assertEquals(PhoneUiState(loggedOut = true), viewModel.state.value)
        }
    }

    /** Un `io` en hilos reales que avisa cuando termina su bloque: ahi la reanudacion ya esta encolada en Main. */
    private class AwaitableIo(
        private val inner: ControlledIo,
    ) : CoroutineDispatcher() {
        private val done = CountDownLatch(1)

        fun awaitDone() = assertTrue("la llamada no termino", done.await(5, TimeUnit.SECONDS))

        override fun dispatch(
            context: CoroutineContext,
            block: Runnable,
        ) {
            inner.dispatch(context) {
                block.run()
                done.countDown()
            }
        }
    }

    private companion object {
        const val CHALLENGE = "7c2a737a-018f-4c2d-9a11-6f0d3c1e8a09"
        const val SENT = """{"data":{"sent":true,"channel":"sms"}}"""
        const val VERIFIED = """{"data":{"verified":true,"phone":"+51987654321"}}"""
        const val TRANSFERRED = """{"data":{"verified":true,"phone":"+51987654321","transferred":true}}"""
        const val UNAUTHORIZED = """{"type":"about:blank","title":"No autorizado","status":401,"code":"unauthorized"}"""
        const val INTERNAL = """{"type":"about:blank","title":"Error","status":500,"code":"internal_error"}"""
        const val RATE_LIMITED = """
            {"type":"about:blank","title":"Demasiados intentos","status":429,"code":"rate_limited",
             "detail":"Ya pediste 3 códigos hoy. Inténtalo mañana."}
        """
        const val CONFLICT_PLAIN = """
            {"type":"about:blank","title":"Conflicto","status":409,"code":"conflict",
             "detail":"El código ya no sirve. Pide uno nuevo."}
        """

        // El texto lo fija el vector compartido con el servidor (celular-otra-cuenta.json).
        val CONFLICT_OTHER_ACCOUNT =
            """{"type":"about:blank","title":"Conflicto","status":409,"code":"conflict","detail":"$OTHER_ACCOUNT_DETAIL"}"""
        const val CONFLICT_TRANSFER = """
            {"type":"about:blank","title":"Conflicto","status":409,"code":"conflict",
             "detail":"Ese número ya está verificado en otra cuenta.",
             "transfer":{"challengeId":"$CHALLENGE","expiresAt":"2026-10-30T10:10:00-05:00"}}
        """
        const val VALIDATION = """
            {"type":"about:blank","title":"Datos inválidos","status":422,"code":"validation_error",
             "errors":[{"field":"phone","message":"Número de celular inválido"}]}
        """
    }
}
