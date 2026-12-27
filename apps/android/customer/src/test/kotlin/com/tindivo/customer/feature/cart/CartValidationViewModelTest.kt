package com.tindivo.customer.feature.cart

import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import com.tindivo.core.network.CatalogRepository
import com.tindivo.core.network.ClientInfo
import com.tindivo.core.network.RetryInterceptor
import com.tindivo.core.network.createOkHttpClient
import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.di.CatalogCartMenuSource
import com.tindivo.customer.support.NO_ACCOUNT_SESSION
import com.tindivo.customer.support.NO_ACCOUNT_SESSION_STORE
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset

/**
 * CUS-CRT-005 y CUS-CRT-009: al abrir la bolsa se valida contra la carta vigente y «Continuar» solo avanza si todo está
 * bien (CA-CRT-05, -07, -14, -15). La carta es la de un servidor simulado.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CartValidationViewModelTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val server = MockWebServer()
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var store: CartStore
    private lateinit var catalog: CatalogRepository

    /** La carta que responde el servidor; `null` = el servidor falla. */
    private var menuBody: String? = null
    private var menuRequests = 0

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    menuRequests++
                    val body = menuBody
                    return MockResponse
                        .Builder()
                        .code(if (body == null) 500 else 200)
                        .addHeader("Content-Type", "application/json")
                        .body(body ?: "{\"error\":{\"code\":\"internal\",\"message\":\"x\"}}")
                        .build()
                }
            }
        server.start()
        val baseUrl = server.url("/api/v1").toString().trimEnd('/')
        val client =
            createOkHttpClient(ClientInfo("customer", "0.1.0", "1"), retry = RetryInterceptor(sleeper = { _, _ -> }))
        catalog = CatalogRepository(baseUrl, client, dispatcher)
        store =
            CartStore(
                testDataStore(
                    serializer = CartSerializer,
                    corruptionHandler = ReplaceFileCorruptionHandler<CartSnapshot?>(produceNewData = { null }),
                    scope = CoroutineScope(dispatcher),
                    produceFile = { File(folder.root, "tindivo_cart.json") },
                ),
                NO_ACCOUNT_SESSION,
            )
    }

    @After
    fun tearDown() {
        server.close()
        Dispatchers.resetMain()
    }

    private fun clock() = Clock.fixed(LUNES_MEDIODIA, ZoneOffset.UTC)

    private fun line(
        itemId: Int,
        price: String = "10",
        modifiers: List<CartModifier> = emptyList(),
    ) = CartLine(id(itemId), "Plato $itemId", BigDecimal(price), modifiers, null, 1, null)

    private fun id(n: Int) = "00000000-0000-4000-8000-00000000000$n"

    private fun dish(
        n: Int,
        price: String = "10",
        available: Boolean = true,
        from: String? = null,
        to: String? = null,
        groups: String = "[]",
    ) = """{"id":"${id(n)}","category_id":"$CATEGORY","name":"Plato $n","description":null,"base_price":$price,
        "image_url":null,"image_hue":null,"is_available":$available,"is_compact":true,"badges":[],"display_order":$n,
        "available_days":null,"available_from":${from?.let { "\"$it\"" }},"available_to":${to?.let { "\"$it\"" }},
        "modifier_groups":$groups}"""

    private fun menu(
        vararg dishes: String,
        schedule: String = "[]",
        primary: String = "catalog_full",
        openingConfirmed: Boolean? = null,
    ) = """{"data":{"business":{"id":"$BUSINESS","slug":"don-lucho","name":"Don Lucho","accent_color":"F97316",
        "logo_url":null,"banner_url":null,"tagline":null,"categoria":null,"primary_capability":"$primary",
        "estimated_eta_min":25,"estimated_eta_max":40,"coordinates_lat":null,"coordinates_lng":null,"address":null,
        "accepts_web_pickup":true,"accepts_web_delivery":true,"whatsapp_number":null},
        "categories":[{"id":"$CATEGORY","name":"Platos","blurb":null,"display_order":1,
        "items":[${dishes.joinToString(",")}]}],"schedule":$schedule,"opening_confirmed":$openingConfirmed}}"""

    /** Cada estado que publicó la bolsa, en orden: si algo parpadea, sale aquí. */
    private val published = mutableListOf<CartUiState>()

    private suspend fun TestScope.openBag(
        vararg lines: CartLine,
        clock: Clock = clock(),
        serverClock: ServerClock = ServerClock(clock),
    ): CartViewModel {
        lines.forEach { store.add(BUSINESS, "Don Lucho", it) }
        val viewModel = CartViewModel(store, NO_ACCOUNT_SESSION_STORE, CatalogCartMenuSource(catalog), serverClock)
        // Mantiene viva la suscripción: el estado se calcula solo mientras alguien lo mira.
        backgroundScope.launch(dispatcher) { viewModel.state.collect { published += it } }
        return viewModel
    }

    /** La hora del celular, que avanza con el tiempo de la prueba; cuenta cuántas veces se mira. */
    private class PhoneClock(
        private val scope: TestScope,
        private val start: Instant,
    ) : Clock() {
        var reads = 0

        override fun instant(): Instant {
            reads++
            return start.plusMillis(scope.testScheduler.currentTime)
        }

        override fun getZone(): ZoneId = ZoneOffset.UTC

        override fun withZone(zone: ZoneId?): Clock = this
    }

    private fun TestScope.advance(millis: Long) {
        advanceTimeBy(millis)
        runCurrent()
    }

    private fun CartViewModel.filledNow() = state.value as CartUiState.Filled

    private suspend fun CartViewModel.settled(): CartUiState.Filled =
        state.first { it is CartUiState.Filled && it.gate != ContinueGate.Validating } as CartUiState.Filled

    @Test
    fun `CA-CRT-05 un plato agotado se avisa en su linea y Continuar no avanza hasta quitarla`() =
        runTest {
            menuBody = menu(dish(1, available = false), dish(2))
            val viewModel = openBag(line(1), line(2))

            val ui = viewModel.settled()

            assertEquals(LineIssue.SoldOut, ui.lines[0].issue)
            assertNull(ui.lines[1].issue)
            assertEquals(ContinueGate.InvalidLines, ui.gate)

            viewModel.remove(ui.bag, ui.lines[0].signature)
            val after = viewModel.state.first { it is CartUiState.Filled && it.lines.size == 1 } as CartUiState.Filled
            assertEquals(ContinueGate.Ready, after.gate)
        }

    @Test
    fun `CA-CRT-05 un plato con otro precio se avisa en su linea y Continuar no avanza`() =
        runTest {
            menuBody = menu(dish(1, price = "12"))
            val viewModel = openBag(line(1, price = "10"))

            val ui = viewModel.settled()

            assertEquals(LineIssue.PriceChanged, ui.lines.single().issue)
            assertEquals(ContinueGate.InvalidLines, ui.gate)
        }

    @Test
    fun `un plato que ya no esta en la carta, uno fuera de franja y una opcion retirada se avisan cada uno`() =
        runTest {
            menuBody = menu(dish(2, from = "18:00", to = "22:00"), dish(3))
            val gone = line(1)
            val outOfWindow = line(2)
            val optionGone = line(3, modifiers = listOf(CartModifier("ya-no-existe", "Salsa", "Ají", BigDecimal("1"))))
            val viewModel = openBag(gone, outOfWindow, optionGone)

            val ui = viewModel.settled()

            assertEquals(
                listOf(LineIssue.Removed, LineIssue.OutOfWindow, LineIssue.OptionRemoved),
                ui.lines.map { it.issue },
            )
            assertEquals(ContinueGate.InvalidLines, ui.gate)
        }

    @Test
    fun `una bolsa que coincide con la carta deja continuar`() =
        runTest {
            menuBody = menu(dish(1), dish(2))
            val viewModel = openBag(line(1), line(2))

            val ui = viewModel.settled()

            assertEquals(ContinueGate.Ready, ui.gate)
            assertEquals(listOf(null, null), ui.lines.map { it.issue })
        }

    @Test
    fun `CA-CRT-07 con el negocio cerrado Continuar no avanza y dice por que`() =
        runTest {
            val lunesDesdeLas18 =
                """[{"day_of_week":0,"is_open":true,"shift1_start":"18:00","shift1_end":"22:00",
                "shift2_start":null,"shift2_end":null}]"""
            menuBody = menu(dish(1), schedule = lunesDesdeLas18)
            val viewModel = openBag(line(1))

            assertEquals(ContinueGate.Closed, viewModel.settled().gate)
        }

    @Test
    fun `un negocio que paso a modo catalogo no deja continuar y gana a cerrado`() =
        runTest {
            val cerrado =
                """[{"day_of_week":0,"is_open":true,"shift1_start":"18:00","shift1_end":"22:00",
                "shift2_start":null,"shift2_end":null}]"""
            menuBody = menu(dish(1), schedule = cerrado, primary = "catalog_only")
            val viewModel = openBag(line(1))

            assertEquals(ContinueGate.CatalogOnly, viewModel.settled().gate)
        }

    @Test
    fun `CA-CRT-14 si la carta no responde Continuar no avanza, se ofrece Reintentar y al responder se valida`() =
        runTest {
            menuBody = null
            val viewModel = openBag(line(1, price = "10"))

            assertEquals(ContinueGate.Retry, viewModel.settled().gate)

            // La carta vuelve, con otro precio: al reintentar la validación se repite y marca la línea.
            menuBody = menu(dish(1, price = "12"))
            viewModel.retry()
            val ui = viewModel.state.first { it is CartUiState.Filled && it.gate == ContinueGate.InvalidLines }

            assertEquals(LineIssue.PriceChanged, (ui as CartUiState.Filled).lines.single().issue)
        }

    @Test
    fun `reintentar sin haber fallado no vuelve a pedir la carta`() =
        runTest {
            menuBody = menu(dish(1))
            val viewModel = openBag(line(1))
            viewModel.settled()
            val before = menuRequests

            viewModel.retry()

            assertEquals(before, menuRequests)
        }

    @Test
    fun `CA-CRT-15 un importe que el servidor manda roto da raya en la linea, en el subtotal, y no deja continuar`() =
        runTest {
            menuBody = menu(dish(1, price = "12.345"), dish(2))
            val viewModel = openBag(line(1), line(2))

            val ui = viewModel.settled()

            assertEquals(LineIssue.PriceUnavailable, ui.lines[0].issue)
            assertEquals("—", ui.lines[0].total)
            assertEquals("—", ui.subtotal)
            assertEquals(ContinueGate.UnreadableAmount, ui.gate)

            // La línea se puede quitar y entonces el total vuelve.
            viewModel.remove(ui.bag, ui.lines[0].signature)
            val after = viewModel.state.first { it is CartUiState.Filled && it.lines.size == 1 } as CartUiState.Filled
            assertEquals(ContinueGate.Ready, after.gate)
            assertEquals(requireAmountText(BigDecimal("10")), after.subtotal)
        }

    @Test
    fun `un plato con opciones validas, tal como estaba en la carta, deja continuar`() =
        runTest {
            val groups =
                """[{"id":"22222222-2222-4222-8222-222222222222","name":"Salsa","selection_type":"single",
                "is_required":true,"min_selections":1,"max_selections":1,"price_display":"delta",
                "options":[{"id":"33333333-3333-4333-8333-333333333333","name":"Ají","description":null,
                "additional_price":1.5}]}]"""
            menuBody = menu(dish(1, groups = groups))
            val chosen = CartModifier("33333333-3333-4333-8333-333333333333", "Salsa", "Ají", BigDecimal("1.50"))
            val viewModel = openBag(line(1, modifiers = listOf(chosen)))

            val ui = viewModel.settled()

            assertNull(ui.lines.single().issue)
            assertEquals(ContinueGate.Ready, ui.gate)
        }

    @Test
    fun `CA-CRT-07 con la bolsa a la vista, al llegar la apertura deja continuar sola y sin parpadeo`() =
        runTest {
            menuBody = menu(dish(1), schedule = LUNES_18_A_22)
            val phone = PhoneClock(this, lunes("17:59"))
            val viewModel = openBag(line(1), clock = phone)
            assertEquals(ContinueGate.Closed, viewModel.settled().gate)
            published.clear()
            val requests = menuRequests
            val reads = phone.reads

            advance(59_999)
            assertEquals(ContinueGate.Closed, viewModel.filledNow().gate)
            assertEquals("Se espera hasta la hora: no se mira el reloj a cada rato", reads, phone.reads)

            advance(1)
            assertEquals(ContinueGate.Ready, viewModel.filledNow().gate)
            assertEquals("Un solo cambio en la pantalla", 1, published.size)
            assertEquals("Sin volver a pedir la carta", requests, menuRequests)
        }

    @Test
    fun `CA-CRT-07 con la bolsa a la vista, al llegar el cierre dice cuando abre`() =
        runTest {
            menuBody = menu(dish(1), schedule = LUNES_18_A_22)
            val viewModel = openBag(line(1), clock = PhoneClock(this, lunes("21:59")))
            assertEquals(ContinueGate.Ready, viewModel.settled().gate)
            published.clear()

            advance(60_000)

            assertEquals(ContinueGate.Closed, viewModel.filledNow().gate)
            assertEquals("18:00", viewModel.filledNow().closed?.opensAt)
            assertEquals(1, published.size)
        }

    @Test
    fun `con la bolsa a la vista, a medianoche lo que abria mañana pasa a abrir hoy`() =
        runTest {
            val martesDesdeLas9 =
                """[{"day_of_week":1,"is_open":true,"shift1_start":"09:00","shift1_end":"15:00",
                "shift2_start":null,"shift2_end":null}]"""
            menuBody = menu(dish(1), schedule = martesDesdeLas9)
            val viewModel = openBag(line(1), clock = PhoneClock(this, lunes("23:30")))
            assertEquals(1, viewModel.settled().closed?.daysAhead)

            advance(30 * 60_000L)
            assertEquals(0, viewModel.filledNow().closed?.daysAhead)

            advance(9 * 60 * 60_000L)
            assertEquals(ContinueGate.Ready, viewModel.filledNow().gate)
        }

    @Test
    fun `con la bolsa a la vista, un plato que sale de su franja se avisa en su linea`() =
        runTest {
            menuBody = menu(dish(1, from = "11:00", to = "15:00"))
            val viewModel = openBag(line(1), clock = PhoneClock(this, lunes("14:59")))
            assertEquals(ContinueGate.Ready, viewModel.settled().gate)

            advance(60_000)

            assertEquals(
                LineIssue.OutOfWindow,
                viewModel
                    .filledNow()
                    .lines
                    .single()
                    .issue,
            )
        }

    @Test
    fun `si la carta se leyo antes de confirmar la jornada, a la apertura se relee una vez y sin parpadeo`() =
        runTest {
            menuBody = menu(dish(1), schedule = LUNES_18_A_22, openingConfirmed = false)
            val viewModel = openBag(line(1), clock = PhoneClock(this, lunes("17:59")))
            assertEquals("18:00", viewModel.settled().closed?.opensAt)
            published.clear()
            val requests = menuRequests
            menuBody = menu(dish(1), schedule = LUNES_18_A_22, openingConfirmed = true)

            advance(60_000)

            assertEquals(requests + 1, menuRequests)
            assertEquals(listOf(ContinueGate.Ready), published.map { (it as CartUiState.Filled).gate })
        }

    @Test
    fun `si a la apertura nadie confirmo la jornada, sigue cerrado y no se insiste`() =
        runTest {
            menuBody = menu(dish(1), schedule = LUNES_18_A_22, openingConfirmed = false)
            val viewModel = openBag(line(1), clock = PhoneClock(this, lunes("17:59")))
            viewModel.settled()
            val requests = menuRequests

            advance(60 * 60_000L)

            assertEquals(ContinueGate.Closed, viewModel.filledNow().gate)
            assertNull(viewModel.filledNow().closed?.opensAt)
            assertEquals(requests + 1, menuRequests)
        }

    @Test
    fun `con la hora del celular mal puesta manda la del servidor, tambien si llega con la bolsa a la vista`() =
        runTest {
            menuBody = menu(dish(1), schedule = LUNES_18_A_22)
            // El celular va tres horas atrasado: por su hora, el negocio recién abriría dentro de tres horas.
            val clock = ServerClock(PhoneClock(this, lunes("14:59")), nanos = { testScheduler.currentTime * 1_000_000 })
            val viewModel = openBag(line(1), serverClock = clock)
            assertEquals(ContinueGate.Closed, viewModel.settled().gate)

            clock.sync("2026-10-26T22:59:00.000Z")
            runCurrent()
            assertEquals(ContinueGate.Closed, viewModel.filledNow().gate)

            advance(60_000)
            assertEquals(ContinueGate.Ready, viewModel.filledNow().gate)
        }

    @Test
    fun `al volver a verse, la bolsa mira la hora aunque la espera no haya corrido con el celular dormido`() =
        runTest {
            menuBody = menu(dish(1), schedule = LUNES_18_A_22)
            var now = lunes("17:00")
            val phone =
                object : Clock() {
                    override fun instant() = now

                    override fun getZone(): ZoneId = ZoneOffset.UTC

                    override fun withZone(zone: ZoneId?): Clock = this
                }
            val viewModel = openBag(line(1), clock = phone)
            assertEquals(ContinueGate.Closed, viewModel.settled().gate)

            now = lunes("18:30")
            viewModel.onShown()
            runCurrent()

            assertEquals(ContinueGate.Ready, viewModel.filledNow().gate)
        }

    @Test
    fun `al volver a la bolsa se relee la carta sin parpadeo, y al abrirla no se pide dos veces`() =
        runTest {
            menuBody = menu(dish(1))
            val viewModel = openBag(line(1))
            viewModel.onShown()
            assertEquals(ContinueGate.Ready, viewModel.settled().gate)
            assertEquals(1, menuRequests)
            published.clear()

            menuBody = menu(dish(1, available = false))
            viewModel.onShown()
            viewModel.state.first { it is CartUiState.Filled && it.gate == ContinueGate.InvalidLines }

            assertEquals(2, menuRequests)
            assertEquals(
                "Un solo cambio, sin «Cargando…»",
                listOf(ContinueGate.InvalidLines),
                published.map { (it as CartUiState.Filled).gate },
            )
            advance(60 * 60_000L)
            assertEquals("Una lectura por vuelta, no un bucle", 2, menuRequests)
        }

    @Test
    fun `si al volver la carta no responde, se queda la que habia`() =
        runTest {
            menuBody = menu(dish(1))
            val viewModel = openBag(line(1))
            viewModel.onShown()
            viewModel.settled()
            published.clear()

            menuBody = null
            viewModel.onShown()
            advance(1_000)
            val requests = menuRequests

            assertEquals(ContinueGate.Ready, viewModel.filledNow().gate)
            assertEquals(emptyList<CartUiState>(), published)
            advance(60 * 60_000L)
            assertEquals(requests, menuRequests)
        }

    @Test
    fun `si la carta habia fallado, al volver se intenta otra vez sin tocar Reintentar`() =
        runTest {
            val viewModel = openBag(line(1))
            viewModel.onShown()
            assertEquals(ContinueGate.Retry, viewModel.settled().gate)

            menuBody = menu(dish(1))
            viewModel.onShown()

            val ready = viewModel.state.first { it is CartUiState.Filled && it.gate == ContinueGate.Ready }
            assertEquals(ContinueGate.Ready, (ready as CartUiState.Filled).gate)
        }

    private companion object {
        const val LUNES_18_A_22 =
            """[{"day_of_week":0,"is_open":true,"shift1_start":"18:00","shift1_end":"22:00",
            "shift2_start":null,"shift2_end":null}]"""

        /** Las `HH:MM` de Lima de ese lunes. */
        fun lunes(time: String): Instant = OffsetDateTime.parse("2026-10-26T$time:00-05:00").toInstant()

        const val BUSINESS = "8f1f2b5e-6d3c-4a7b-9e10-1a2b3c4d5e6f"
        const val CATEGORY = "11111111-1111-4111-8111-111111111111"

        /** Lunes a mediodía en Lima. */
        val LUNES_MEDIODIA: Instant = Instant.parse("2026-10-26T17:00:00Z")
    }
}
