package com.tindivo.customer.navigation

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.printToString
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import com.tindivo.core.designsystem.TindivoTheme
import com.tindivo.core.network.AddressRepository
import com.tindivo.core.network.BearerAuthInterceptor
import com.tindivo.core.network.CatalogRepository
import com.tindivo.core.network.CheckoutRepository
import com.tindivo.core.network.ClientInfo
import com.tindivo.core.network.CustomerRepository
import com.tindivo.core.network.RetryInterceptor
import com.tindivo.core.network.SystemRepository
import com.tindivo.core.network.createOkHttpClient
import com.tindivo.customer.config.ConfigService
import com.tindivo.customer.config.ServerClock
import com.tindivo.customer.di.CatalogCartMenuSource
import com.tindivo.customer.feature.cart.CartDestination
import com.tindivo.customer.feature.cart.CartSerializer
import com.tindivo.customer.feature.cart.CartSnapshot
import com.tindivo.customer.feature.cart.CartStore
import com.tindivo.customer.feature.cart.CartViewModel
import com.tindivo.customer.feature.catalog.business.BusinessCartViewModel
import com.tindivo.customer.feature.catalog.business.BusinessDestination
import com.tindivo.customer.feature.catalog.business.BusinessRoute
import com.tindivo.customer.feature.catalog.business.BusinessViewModel
import com.tindivo.customer.feature.catalog.home.CatalogHomeDestination
import com.tindivo.customer.feature.catalog.home.CatalogHomeViewModel
import com.tindivo.customer.feature.catalog.home.HomeAddressViewModel
import com.tindivo.customer.feature.catalog.home.HomeBagViewModel
import com.tindivo.customer.feature.checkout.CheckoutActions
import com.tindivo.customer.feature.checkout.CheckoutDestination
import com.tindivo.customer.feature.checkout.CheckoutGps
import com.tindivo.customer.feature.checkout.CheckoutLoader
import com.tindivo.customer.feature.checkout.CheckoutViewModel
import com.tindivo.customer.feature.checkout.FakeAttemptLookup
import com.tindivo.customer.feature.checkout.LocalAccountName
import com.tindivo.customer.feature.checkout.LocalSupportNumber
import com.tindivo.customer.feature.checkout.MemoryLedgerStore
import com.tindivo.customer.feature.checkout.OrderAttemptLedger
import com.tindivo.customer.feature.checkout.QuoteDebounce
import com.tindivo.customer.feature.checkout.SessionTokens
import com.tindivo.customer.feature.checkout.addressesJson
import com.tindivo.customer.feature.checkout.profileJson
import com.tindivo.customer.feature.checkout.sessionJwt
import com.tindivo.customer.feature.orders.MonotonicClock
import com.tindivo.customer.feature.orders.OrderDetailRoute
import com.tindivo.customer.feature.orders.OrderDetailScreen
import com.tindivo.customer.feature.orders.OrderDetailViewModel
import com.tindivo.customer.feature.orders.PollingDelay
import com.tindivo.customer.feature.orders.monotonicNanos
import com.tindivo.customer.session.FakeSessionStore
import com.tindivo.customer.support.testDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Clock
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

/**
 * TST-6: el flujo crítico de compra del cliente, con la interfaz real, contra una API simulada. Recorre Inicio →
 * negocio → plato → bolsa → checkout → confirmar → pedido creado → seguimiento, con las rutas y callbacks de
 * [AppNavHost] copiados en un grafo propio, y las pantallas, ViewModels y repositorios reales. Son dobles de prueba:
 * el servidor (MockWebServer, con las formas del contrato REST v1), la sesión (`FakeSessionStore`), la fuente del
 * Bearer (`SessionTokens`, el `AccessTokenSource` falso que alimenta a `BearerAuthInterceptor`, distinto de
 * `FakeSessionStore`), la lectura de ubicación (`CheckoutGps { null }`), el almacén del libro de intentos
 * (`MemoryLedgerStore`) y su consulta de intentos (`FakeAttemptLookup`, definidos en `CheckoutFixtures.kt`), el
 * debounce de la cotización (`QuoteDebounce { }`), la espera del seguimiento (`PollingDelay`) y un DataStore temporal
 * para la bolsa. El libro `OrderAttemptLedger`, el generador de claves y la transmisión de la clave en
 * `CheckoutViewModel` son los reales. Hilt queda fuera: cada ViewModel se arma a mano con los mismos colaboradores que
 * le da la app (la prueba no añade dependencias).
 *
 * El recorrido es: delivery, dirección guardada, pago adelantado (sin ubicación ni efectivo que elegir).
 *
 * Lo que esta prueba NO cubre (huecos conocidos):
 * - El grafo está copiado: si alguien cambia las rutas o los callbacks de [AppNavHost], esta prueba no se entera.
 * - El seguimiento se monta con `OrderDetailScreen` y el ViewModel real, sin el bloque de pago adelantado ni los demás
 *   ViewModels de `OrderDetailDestination` (cancelar, ayuda, tiempos, nombre).
 * - Solo el pago adelantado: ni contraentrega (efectivo, Yape al motorizado, lectura de ubicación) ni recojo.
 * - D-49 (que el pedido se confirme en dos toques) no se mide: la prueba espera cada paso con `waitUntil`.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
// Sin Conscrypt: rompe las pruebas de Tink (sesión) que comparten proceso con las de Robolectric.
@ConscryptMode(ConscryptMode.Mode.OFF)
@Config(qualifiers = "w390dp-h844dp-xhdpi")
class PurchaseFlowTest {
    @get:Rule
    val compose: AndroidComposeTestRule<*, ComponentActivity> = createAndroidComposeRule<ComponentActivity>()

    @get:Rule
    val folder = TemporaryFolder()

    private val server = MockWebServer()
    private val requests = CopyOnWriteArrayList<RecordedRequest>()
    private val handlers = mutableMapOf<String, (RecordedRequest) -> MockResponse>()

    /** Las peticiones que llegaron sin manejador (responden 404): la prueba afirma cuáles son, ninguna en silencio. */
    private val unhandled = CopyOnWriteArrayList<String>()

    private val session = FakeSessionStore()
    private val tokens = SessionTokens(token = sessionJwt("user-1"))
    private val io = Dispatchers.IO

    /** Los alcances de fondo de la prueba (ConfigService y DataStore de la bolsa): se cancelan al terminar. */
    private val scopesJob = Job()

    /** El libro de intentos es uno solo por cuenta y proceso, como el de la app: lo comparten todas las compras. */
    private val ledger = OrderAttemptLedger(MemoryLedgerStore(), FakeAttemptLookup())

    private lateinit var catalog: CatalogRepository
    private lateinit var addresses: AddressRepository
    private lateinit var customer: CustomerRepository
    private lateinit var checkout: CheckoutRepository
    private lateinit var loader: CheckoutLoader
    private lateinit var configService: ConfigService
    private lateinit var cartStore: CartStore
    private lateinit var nav: NavHostController

    @Before
    fun setUp() {
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    requests += request
                    val key = "${request.method} ${request.url.encodedPath.removePrefix("/api/v1")}"
                    return handlers[key]?.invoke(request) ?: run {
                        unhandled += key
                        json(404, PROBLEM_404)
                    }
                }
            }
        server.start()
        val baseUrl = server.url("/api/v1").toString().trimEnd('/')
        val client =
            createOkHttpClient(
                ClientInfo("customer", "0.1.0", "1"),
                retry = RetryInterceptor(sleeper = { _, _ -> }),
                auth = BearerAuthInterceptor(server.url("/"), tokens),
            )
        catalog = CatalogRepository(baseUrl, client, io)
        addresses = AddressRepository(baseUrl, client, io)
        customer = CustomerRepository(baseUrl, client, io)
        checkout = CheckoutRepository(baseUrl, client, io)
        loader = CheckoutLoader(customer, addresses, catalog, checkout)
        configService = ConfigService(SystemRepository(baseUrl, client, io), "0.1.0", CoroutineScope(io + scopesJob))
        cartStore =
            CartStore(
                testDataStore(
                    serializer = CartSerializer,
                    corruptionHandler =
                        androidx.datastore.core.handlers
                            .ReplaceFileCorruptionHandler<CartSnapshot?> { null },
                    scope = CoroutineScope(io + scopesJob),
                    produceFile = { File(folder.root, "tindivo_cart.json") },
                ),
                session.state,
            )
        handlers["GET /public/businesses"] = { json(200, """{"data":[$BUSINESS_LIST_ITEM]}""") }
        handlers["GET /public/businesses/$BUSINESS_ID"] = { json(200, MENU_JSON) }
        handlers["GET /customer/profile"] = { json(200, profileJson()) }
        handlers["GET /customer/addresses"] = { json(200, addressesJson()) }
    }

    @After
    fun tearDown() {
        server.close()
        scopesJob.cancel()
    }

    @Test
    fun `el cliente recorre la compra completa con envio completo hasta ver su pedido creado`() = comprar(promo = false)

    @Test
    fun `el cliente recorre la compra completa con envio gratis por la promo hasta ver su pedido creado`() =
        comprar(promo = true)

    @Test
    fun `dos compras de la misma cuenta mandan claves de idempotencia distintas`() {
        handlers["POST /customer/checkout/quote"] = { json(200, fill(QUOTE_TEMPLATE, promo = false)) }
        handlers["POST /customer/orders"] = { json(201, fill(CREATED_TEMPLATE, promo = false)) }
        handlers["GET /customer/orders/$ORDER_ID"] = { json(200, fill(ORDER_DETAIL_TEMPLATE, promo = false)) }
        compose.setContent { TindivoTheme { PurchaseGraph() } }

        buyFromHome(promo = false)
        compose.waitForText("#TDV-ABCD2345")
        // La primera compra ya está creada: se vuelve a Inicio y se hace otra igual con la misma cuenta y el mismo libro.
        compose.runOnUiThread { nav.popBackStack() }
        buyFromHome(promo = false)
        compose.waitForText("#TDV-ABCD2345")

        val keys =
            requests
                .filter { it.method == "POST" && it.url.encodedPath == "/api/v1/customer/orders" }
                .map { UUID.fromString(it.headers["Idempotency-Key"]) }
        assertEquals("pedidos enviados: $keys", 2, keys.size)
        assertNotEquals("la segunda compra reutilizó la clave de la primera", keys[0], keys[1])
        assertBagEmptyAndNothingUnhandled()
    }

    @Test
    fun `bloqueado por un pago abre ese pedido y al volver ya puede pedir`() {
        handlers["POST /customer/checkout/quote"] = { json(200, fill(QUOTE_TEMPLATE, promo = false)) }
        handlers["POST /customer/orders"] = { json(409, PAYMENT_BLOCKED) }
        handlers["GET /customer/orders/$ORDER_ID"] = { json(200, fill(ORDER_DETAIL_TEMPLATE, promo = false)) }
        compose.setContent {
            // La vista de bloqueo arma su enlace de ayuda con estos dos datos; sin ellos los pide a Hilt.
            CompositionLocalProvider(LocalSupportNumber provides "51987654321", LocalAccountName provides "Rosa") {
                TindivoTheme { PurchaseGraph() }
            }
        }
        buyFromHome(promo = false)

        compose.waitForText("Ver el pedido #ABCD2345")
        compose.onNodeWithText("Ver el pedido #ABCD2345", useUnmergedTree = true).performClick()
        compose.waitForText("#TDV-ABCD2345")
        handlers["POST /customer/orders"] = { json(201, fill(CREATED_TEMPLATE, promo = false)) }
        compose.runOnUiThread { nav.popBackStack() }

        // Sin tocar nada: el checkout se volvió a leer y vuelve el formulario, con la bolsa intacta.
        payInAdvance(promo = false)
        compose.waitForText("#TDV-ABCD2345")
        assertBagEmptyAndNothingUnhandled()
    }

    /** La promoción acaba entre la cotización (S/ 12.50) y el pedido, y el servidor lo crea igual por S/ 17.50. */
    @Test
    fun `el pedido que nace con otro total lo avisa al abrirse y ya no al reabrirlo`() {
        handlers["POST /customer/checkout/quote"] = { json(200, fill(QUOTE_TEMPLATE, promo = true)) }
        handlers["POST /customer/orders"] = { json(201, fill(CREATED_TEMPLATE, promo = false)) }
        handlers["GET /customer/orders/$ORDER_ID"] = { json(200, fill(ORDER_DETAIL_TEMPLATE, promo = false)) }
        compose.setContent { TindivoTheme { PurchaseGraph() } }

        buyFromHome(promo = true)
        compose.waitForText("#TDV-ABCD2345")
        assertEquals(
            listOf("El total de tu pedido es S/ 17.50. Cambió mientras lo confirmabas."),
            compose.totalNotices(),
        )

        // El mismo pedido abierto después (Mis pedidos, un aviso): ya se dijo.
        compose.runOnUiThread { nav.popBackStack() }
        compose.waitUntil(WAIT_MS) { compose.totalNotices().isEmpty() }
        compose.runOnUiThread { nav.openOrder(ORDER_ID) }
        compose.waitForText("#TDV-ABCD2345")
        assertEquals(emptyList<String>(), compose.totalNotices())
    }

    private fun comprar(promo: Boolean) {
        handlers["POST /customer/checkout/quote"] = { json(200, fill(QUOTE_TEMPLATE, promo)) }
        handlers["POST /customer/orders"] = { json(201, fill(CREATED_TEMPLATE, promo)) }
        handlers["GET /customer/orders/$ORDER_ID"] = { json(200, fill(ORDER_DETAIL_TEMPLATE, promo)) }
        compose.setContent { TindivoTheme { PurchaseGraph() } }

        buyFromHome(promo)

        // Pedido creado: el seguimiento muestra el pedido que devolvió el servidor, y la pila queda Inicio + detalle.
        compose.waitForText("#TDV-ABCD2345")
        assertEquals(
            listOf("CatalogHomeRoute", "OrderDetailRoute"),
            nav.currentBackStack.value
                .filter { it.destination.route != null && it.destination !is androidx.navigation.NavGraph }
                .map {
                    it.destination.route
                        ?.substringAfterLast('.')
                        ?.substringBefore('/')
                        ?.substringBefore('?')
                },
        )

        assertEquals("nació con el total confirmado: sin aviso", emptyList<String>(), compose.totalNotices())

        // La cotización se pidió al servidor para un delivery, y su total es el que ve la persona.
        val quote = requests.filter { it.method == "POST" && it.url.encodedPath == "/api/v1/customer/checkout/quote" }
        val quoted = quote.map { jsonBody(it).getValue("deliveryMethod").jsonPrimitive.content }
        assertTrue("cotizaciones: $quoted", quoted.isNotEmpty() && quoted.all { it == "delivery" })

        // Lo que viajó al servidor: el pedido exacto (la dirección guardada por defecto) y una clave de idempotencia.
        val order = requests.single { it.method == "POST" && it.url.encodedPath == "/api/v1/customer/orders" }
        assertOrderRequest(order)
        assertTrue(requests.any { it.url.encodedPath == "/api/v1/customer/orders/$ORDER_ID" })

        assertBagEmptyAndNothingUnhandled()
    }

    /** Desde Inicio: abre el negocio, agrega el plato, pasa por la bolsa y confirma el pedido en el checkout. */
    private fun buyFromHome(promo: Boolean) {
        // Inicio: la lista viene de la API simulada.
        compose.waitForText("Pollería Don Lucho")
        compose.onNodeWithText("Pollería Don Lucho", useUnmergedTree = true).performClick()

        // Negocio: la carta; se abre el plato y se agrega a la bolsa.
        compose.waitForText("1/4 de pollo")
        compose.onNodeWithText("1/4 de pollo", useUnmergedTree = true).performClick()
        compose.waitForTag(DISH_ADD)
        compose.onNodeWithTag(DISH_ADD).performClick()

        // La barra de la bolsa aparece con lo agregado; se abre la bolsa.
        // La barra se lee entera como un solo botón («Ver mi bolsa, 1 unidad · S/ 12.50»).
        compose.waitForDescription("Ver mi bolsa")
        compose.onNode(hasContentDescription("Ver mi bolsa", substring = true)).performClick()
        compose.waitForText("Mi bolsa")
        // Mientras la bolsa se revisa contra la carta, el botón dice otra cosa y no avanza: se espera a que se pueda tocar.
        // También se lee entero («Continuar, S/ 12.50»).
        val next = hasContentDescription("Continuar, ", substring = true) and isEnabled()
        compose.waitUntil(WAIT_MS) { compose.onAllNodes(next).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(next).performClick()
        payInAdvance(promo)
    }

    /** En el checkout: elige el pago adelantado y confirma con el total del servidor. */
    private fun payInAdvance(promo: Boolean) {
        // Checkout: carga perfil, direcciones y cotización del servidor; se elige pago adelantado y se confirma. Con dos
        // filas (CUS-CHK-024) la de Yape o Plin solo es «por adelantado» cuando el servidor no deja pagar al recibir.
        compose.waitForText("Yape o Plin por adelantado")
        // Mientras llega la cotización las opciones aún no responden: se toca hasta que quede elegida. Si es la única
        // disponible ya viene elegida (D-50) y no se toca: un toque de más puede caer en la barra fija y confirmar antes
        // de tiempo.
        val prepaid = hasText("Yape o Plin por adelantado") and hasClickAction()
        val prepaidSelected = {
            compose
                .onNode(prepaid)
                .fetchSemanticsNode()
                .config
                .getOrNull(SemanticsProperties.Selected) == true
        }
        compose.waitUntil(WAIT_MS) {
            if (!prepaidSelected()) compose.onNode(prepaid).performScrollTo().performClick()
            prepaidSelected()
        }
        compose.confirmWithServerTotal(promo)
    }

    /** La bolsa se vació al crear el pedido y no hubo peticiones sin manejador fuera de las declaradas. */
    private fun assertBagEmptyAndNothingUnhandled() {
        compose.waitUntil(WAIT_MS) { runBlocking { cartStore.current() } == null }
        assertEquals("peticiones sin manejador", EXPECTED_UNHANDLED, unhandled.distinct().sorted())
    }

    @androidx.compose.runtime.Composable
    private fun PurchaseGraph() {
        nav = rememberNavController()
        NavHost(navController = nav, startDestination = CatalogHomeRoute) {
            composable<CatalogHomeRoute> {
                val home =
                    remember {
                        CatalogHomeViewModel(catalog, configService, Clock.systemUTC())
                    }
                CatalogHomeDestination(
                    onOpenBusiness = { id -> nav.navigate(BusinessRoute(id)) },
                    onOpenCart = { nav.navigate(CartRoute) },
                    onOpenCourier = {},
                    onOpenStore = {},
                    onOpenAddresses = {},
                    onSignIn = {},
                    viewModel = home,
                    bag = remember { HomeBagViewModel(cartStore, session) },
                    addressViewModel = remember { HomeAddressViewModel(addresses, session) },
                )
            }
            composable<BusinessRoute> { entry ->
                val id = entry.toRoute<BusinessRoute>().id
                BusinessDestination(
                    onBack = { nav.popBackStack() },
                    onOpenCart = { nav.navigate(CartRoute) },
                    viewModel =
                        remember {
                            BusinessViewModel(
                                SavedStateHandle(mapOf("id" to id)),
                                catalog,
                                configService,
                                ServerClock(Clock.systemUTC()),
                            )
                        },
                    cartViewModel = remember { BusinessCartViewModel(cartStore, session) },
                )
            }
            composable<CartRoute> {
                CartDestination(
                    onBack = { nav.popBackStack() },
                    onAddMore = {},
                    onSeeBusinesses = { nav.popBackStack<CatalogHomeRoute>(inclusive = false) },
                    onCheckout = { nav.navigate(CheckoutRoute) },
                    viewModel =
                        remember {
                            CartViewModel(
                                cartStore,
                                session,
                                CatalogCartMenuSource(catalog),
                                ServerClock(Clock.systemUTC()),
                            )
                        },
                )
            }
            composable<CheckoutRoute> {
                CheckoutDestination(
                    actions =
                        CheckoutActions(
                            onBack = { nav.popBackStack() },
                            // Igual que la app: el checkout sale de la pila y el detalle va encima del Inicio.
                            onOrderOpened = nav::openCreatedOrder,
                            onOpenOrders = {},
                            onSignIn = {},
                            onSeeBusinesses = { nav.popBackStack<CatalogHomeRoute>(inclusive = false) },
                            onOpenOrder = nav::openOrder,
                        ),
                    // Como `hiltViewModel()`: vive en la entrada de la pila y sobrevive a tener otra pantalla encima.
                    viewModel = viewModel { checkoutViewModel() },
                    sessionSignedIn = { true },
                )
            }
            composable<OrderDetailRoute> { OrderDetail() }
        }
    }

    /** El seguimiento: el ViewModel real contra la API simulada y la pantalla pura (sin los ViewModels de pago). */
    @androidx.compose.runtime.Composable
    private fun OrderDetail() {
        // Como `hiltViewModel()`: los argumentos le llegan de la ruta, no de la prueba.
        val viewModel =
            viewModel {
                OrderDetailViewModel(
                    createSavedStateHandle(),
                    customer,
                    session,
                    configService,
                    PollingDelay { awaitCancellation() },
                    MonotonicClock { monotonicNanos() },
                )
            }
        val state by viewModel.state.collectAsState()
        OrderDetailScreen(
            state = state,
            onRetry = viewModel::retry,
            onOpenLink = {},
            onBack = { nav.popBackStack() },
            totalChanged = viewModel.totalChanged,
        )
    }

    private fun checkoutViewModel() =
        CheckoutViewModel(
            loader = loader,
            checkout = checkout,
            cartStore = cartStore,
            ledger = ledger,
            sessionStore = session,
            debounce = QuoteDebounce { },
            configService = configService,
            // El pago adelantado no lee ubicación; sin lectura, el pedido no la manda.
            gps = CheckoutGps { null },
            clock = ServerClock(Clock.systemUTC()),
        )

    private companion object {
        /** Rutas que el flujo pide y no se simulan (pedidos de Inicio, medios de pago): caen al 404 y la app las tolera. */
        val EXPECTED_UNHANDLED = listOf("GET /customer/orders", "GET /customer/payment-options")

        const val DISH_ADD = "dish_add"
        const val PAYMENT_BLOCKED =
            """{"type":"about:blank","title":"x","status":409,"code":"conflict","reason":"payment_blocked",""" +
                """"blockingShortId":"ABCD2345","blockingOrderId":"$ORDER_ID","detail":"Tienes un pago pendiente."}"""
        const val PROBLEM_404 = """{"type":"about:blank","title":"x","status":404,"code":"not_found"}"""
    }
}

private const val BUSINESS_ID = "8f1f2b5e-6d3c-4a7b-9e10-1a2b3c4d5e6f"
private const val ITEM_ID = "66666666-6666-4666-8666-666666666666"
private const val ORDER_ID = "99999999-9999-4999-8999-999999999999"

private const val BUSINESS_LIST_ITEM = """
    {"id":"$BUSINESS_ID","slug":"don-lucho","name":"Pollería Don Lucho","accent_color":"F97316",
     "logo_url":null,"banner_url":null,"tagline":null,"categoria":null,"primary_capability":"catalog_full",
     "estimated_eta_min":25,"estimated_eta_max":40,"coordinates_lat":null,"coordinates_lng":null,
     "address":null,"accepts_web_pickup":true,"accepts_web_delivery":true,"whatsapp_number":null,
     "publishes_catalog":true,"is_open_now":true}
"""

private const val MENU_JSON = """
    {"data":{"business":{"id":"$BUSINESS_ID","slug":"don-lucho","name":"Pollería Don Lucho",
     "accent_color":"F97316","logo_url":null,"banner_url":null,"tagline":null,"categoria":null,
     "primary_capability":"catalog_full","estimated_eta_min":25,"estimated_eta_max":40,
     "coordinates_lat":null,"coordinates_lng":null,"address":null,"accepts_web_pickup":true,
     "accepts_web_delivery":true,"whatsapp_number":null},
     "categories":[{"id":"11111111-1111-4111-8111-111111111111","name":"Pollos","blurb":null,
      "display_order":1,"items":[{"id":"$ITEM_ID","category_id":"11111111-1111-4111-8111-111111111111",
      "name":"1/4 de pollo","description":"Con papas","base_price":12.5,"image_url":null,"image_hue":null,
      "is_available":true,"is_compact":false,"badges":[],"display_order":1,"available_days":null,
      "available_from":null,"available_to":null,"modifier_groups":[]}]}],
     "schedule":[],"opening_confirmed":null}}
"""

/**
 * Las dos cotizaciones que el servidor puede dar de verdad. No existe un envío cobrado intermedio: `quote/route.ts`
 * calcula total = subtotal + deliveryCents, y `delivery-quote.ts` fija deliveryCents = 0 si hay envío gratis (promo de
 * lanzamiento o plato) y el nominal en cualquier otro caso, sin descuentos parciales. Por eso no hay una sola
 * cotización con subtotal, total y subtotal + nominal distintos; se usan dos: envío completo (total 17.50) y promo de
 * lanzamiento (total 12.50), con subtotal 12.50 y nominal 5.00 en ambas. Un botón que muestre el subtotal cae en la
 * primera, y uno que muestre subtotal + nominal, en la segunda.
 *
 * Las dos pasan del umbral del prepago (S/ 10.00): el servidor apaga Efectivo y Yape o Plin al recibir
 * (`exceeds_threshold`) y la fila digital es «Yape o Plin por adelantado», la única forma de elegir el prepago desde que
 * «¿Cómo pagas?» tiene dos filas (CUS-CHK-024).
 */
private const val QUOTE_TEMPLATE = """
    {"data":{"businessId":"$BUSINESS_ID","deliveryMethod":"delivery","items":[{"menuItemId":"$ITEM_ID",
     "name":"1/4 de pollo","quantity":1,"unitPrice":"12.50","lineTotal":"12.50"}],"subtotal":"12.50",
     "deliveryBand":"near","nominalDeliveryFee":"5.00","deliveryFee":"@FEE@",
     "freeDelivery":{"applies":@FREE@,"reason":@REASON@},"total":"@TOTAL@","maxChange":"50.00",
     "prepayThreshold":"10.00","exceedsPrepayThreshold":true,
     "payment":{"options":[{"intent":"pending_cash","available":false,"unavailableReason":"exceeds_threshold"},
     {"intent":"pending_yape","available":false,"unavailableReason":"exceeds_threshold"},
     {"intent":"prepaid","available":true,"unavailableReason":null}],
     "cash":{"maxBill":"100.00","maxChange":"50.00","step":"0.50"}}}}
"""

private const val CREATED_TEMPLATE = """
    {"data":{"id":"$ORDER_ID","shortId":"ABCD2345","orderNumber":8,"status":"pending_acceptance",
     "orderAmount":12.5,"deliveryFee":@FEEN@,"total":@TOTALN@,"promoApplied":@FREE@,"pickupTiming":null}}
"""

private const val ORDER_DETAIL_TEMPLATE = """
    {"data":{"id":"$ORDER_ID","shortId":"ABCD2345","orderNumber":8,"status":"pending_acceptance",
     "deliveryMethod":"delivery","paymentIntent":"prepaid","cancelReason":null,"businessId":"$BUSINESS_ID",
     "businessName":"Pollería Don Lucho","amount":"12.50","deliveryFee":"@FEE@","total":"@TOTAL@",
     "createdAt":"2026-10-26T15:00:00.000Z","deliveredAt":null,
     "items":[{"name":"1/4 de pollo","quantity":1,"lineTotal":"12.50","note":null,"modifiers":[]}],
     "customerNotes":null,"deliveryAddress":"Jr. Lima 123","deliveryReference":null,
     "deliveryCoordinates":null,"paysWith":null,"changeToGive":null,"estimatedReadyAt":null,
     "arrivedAtCustomerAt":null,"proofAttempt":0,"paymentVerifiedAt":null,"paymentProofStatus":null,
     "driver":null}}
"""

private fun total(promo: Boolean) = if (promo) "12.50" else "17.50"

private fun fill(
    template: String,
    promo: Boolean,
) = template
    .replace("@FEE@", if (promo) "0.00" else "5.00")
    .replace("@FEEN@", if (promo) "0" else "5")
    .replace("@TOTAL@", total(promo))
    .replace("@TOTALN@", if (promo) "12.5" else "17.5")
    .replace("@FREE@", promo.toString())
    .replace("@REASON@", if (promo) "\"launch_promo\"" else "null")

private const val WAIT_MS = 10_000L
private const val HTTP_300 = 300

private fun jsonBody(request: RecordedRequest) = Json.parseToJsonElement(checkNotNull(request.body).utf8()).jsonObject

/** Lo que viajó en el POST del pedido: el pedido exacto (la dirección guardada por defecto) y sus cabeceras. */
private fun assertOrderRequest(order: RecordedRequest) {
    val body = jsonBody(order)
    assertEquals("delivery", body.getValue("deliveryMethod").jsonPrimitive.content)
    assertEquals("prepaid", body.getValue("paymentIntent").jsonPrimitive.content)
    assertEquals("Jr. Lima 123", body.getValue("deliveryAddress").jsonPrimitive.content)
    assertEquals("Frente al parque", body.getValue("deliveryReference").jsonPrimitive.content)
    val coordinates = body.getValue("coordinates").jsonObject
    assertEquals(
        -9.3333333,
        coordinates
            .getValue("lat")
            .jsonPrimitive.content
            .toDouble(),
        0.0,
    )
    assertEquals(
        -77.5,
        coordinates
            .getValue("lng")
            .jsonPrimitive.content
            .toDouble(),
        0.0,
    )
    val item =
        body
            .getValue("items")
            .jsonArray
            .single()
            .jsonObject
    assertEquals(ITEM_ID, item.getValue("menuItemId").jsonPrimitive.content)
    assertEquals("1", item.getValue("quantity").jsonPrimitive.content)
    assertNotNull(UUID.fromString(order.headers["Idempotency-Key"]))
    assertTrue(order.headers["Authorization"].orEmpty().startsWith("Bearer "))
}

/**
 * Espera a que el botón muestre un total, exige que sea exactamente el del servidor («Confirmar pedido · S/ 17.50»
 * con envío completo, 12.50 con la promo) y lo toca. El espacio de «S/ » puede ser no separable: se normaliza.
 */
private fun AndroidComposeTestRule<*, ComponentActivity>.confirmWithServerTotal(promo: Boolean) {
    val button = onNode(hasContentDescription("Confirmar pedido", substring = true))
    val readLabel = {
        button
            .fetchSemanticsNode()
            .config[SemanticsProperties.ContentDescription]
            .joinToString()
            .replace('\u00a0', ' ')
    }
    waitUntil(WAIT_MS) {
        this
            .onAllNodes(
                hasContentDescription("Confirmar pedido · ", substring = true),
            ).fetchSemanticsNodes()
            .isNotEmpty()
    }
    assertEquals("Confirmar pedido · S/ ${total(promo)}", readLabel())
    button.performClick()
}

/** Los avisos de «nació con otro total» a la vista, con el espacio de «S/ » normalizado. */
private fun AndroidComposeTestRule<*, ComponentActivity>.totalNotices() =
    this
        .onAllNodesWithText("Cambió mientras lo confirmabas", substring = true, useUnmergedTree = true)
        .fetchSemanticsNodes()
        .map { node -> node.config[SemanticsProperties.Text].joinToString().replace('\u00a0', ' ') }

private fun AndroidComposeTestRule<*, ComponentActivity>.waitForText(
    text: String,
    substring: Boolean = false,
) {
    try {
        waitUntil(WAIT_MS) {
            this
                .onAllNodes(
                    androidx.compose.ui.test
                        .hasText(text, substring = substring),
                    useUnmergedTree = true,
                ).fetchSemanticsNodes()
                .isNotEmpty()
        }
    } catch (e: androidx.compose.ui.test.ComposeTimeoutException) {
        // Deja a la vista qué había en pantalla cuando se esperaba «$text».
        throw AssertionError(
            "No apareció «$text». Pantalla:\n" +
                onRoot(useUnmergedTree = true).printToString(maxDepth = 12),
            e,
        )
    }
}

private fun AndroidComposeTestRule<*, ComponentActivity>.waitForDescription(text: String) =
    waitUntil(WAIT_MS) {
        this
            .onAllNodes(hasContentDescription(text, substring = true))
            .fetchSemanticsNodes()
            .isNotEmpty()
    }

private fun AndroidComposeTestRule<*, ComponentActivity>.waitForTag(tag: String) =
    waitUntil(WAIT_MS) { onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty() }

private fun json(
    code: Int,
    body: String,
): MockResponse =
    MockResponse
        .Builder()
        .code(code)
        .addHeader("Content-Type", if (code < HTTP_300) "application/json" else "application/problem+json")
        .body(body)
        .build()
