/**
 * LA CAPTURA DEL PAGO ADELANTADO CUYA RESPUESTA SE PIERDE (2026-12-26).
 *
 * Quien tocó enviar su captura quizá ya transfirió. Si la respuesta se pierde, la pantalla no puede volver a enseñarle el
 * número ni el QR del negocio, tampoco al recargar; sí le deja enviarla otra vez sin gastar otro intento.
 *
 * Con la API, la base y Storage reales: lo único fingido es el corte. El pedido se siembra ya aceptado
 * (`awaiting_payment`), como en `comprobante-real.spec.ts`. Con `CAPTURAS=<carpeta>` guarda cómo se ve cada paso.
 */
import { expect, type Page, type Route, test } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { E2E } from '../apps/api/scripts/e2e-fixtures.ts'

const LOCAL_URL = 'http://127.0.0.1:54321'
const SERVICE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'
const TELEFONO_FIXTURE = '+51999000222'
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const CONFIRMAR = '**/customer/orders/*/prepay-proof'
const PEDIDO = '**/api/v1/public/orders/**'
const SUBIR = '**/storage/v1/object/payment-proofs/**'

const db = createClient(LOCAL_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const sembrados: string[] = []

test.use({ viewport: { width: 390, height: 844 } })

async function borrar(orderId: string) {
  const carpeta = `${E2E.CUSTOMER_USER_ID}/${orderId}`
  const { data: objetos } = await db.storage.from('payment-proofs').list(carpeta)
  const rutas = (objetos ?? []).map((o) => `${carpeta}/${o.name}`)
  if (rutas.length) await db.storage.from('payment-proofs').remove(rutas)
  await db.from('domain_events').delete().eq('aggregate_id', orderId)
  await db.from('order_event_log').delete().eq('order_id', orderId)
  await db.from('orders').delete().eq('id', orderId)
}

async function pedidoEsperandoPago() {
  const { data: vivos } = await db
    .from('orders')
    .select('id')
    .eq('customer_user_id', E2E.CUSTOMER_USER_ID)
    .eq('customer_phone', TELEFONO_FIXTURE)
  for (const o of vivos ?? []) await borrar(o.id)
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const shortId = Array.from(
    { length: 8 },
    () => letras[Math.floor(Math.random() * letras.length)],
  ).join('')
  const { data, error } = await db
    .from('orders')
    .insert({
      business_id: E2E.BUSINESS_ID,
      customer_user_id: E2E.CUSTOMER_USER_ID,
      short_id: shortId,
      customer_phone: TELEFONO_FIXTURE,
      order_amount: 50,
      delivery_fee: 3,
      payment_intent: 'prepaid',
      status: 'awaiting_payment',
      validation_context: 'proof',
      proof_attempt: 0,
      awaiting_payment_at: new Date().toISOString(),
    })
    .select('id')
    .single()
  if (error || !data) throw new Error(`no se pudo sembrar el pedido: ${error?.message}`)
  sembrados.push(data.id)
  return { id: data.id as string, shortId }
}

async function leer(id: string) {
  const { data } = await db.from('orders').select('status, proof_attempt').eq('id', id).single()
  const { data: archivos } = await db.storage
    .from('payment-proofs')
    .list(`${E2E.CUSTOMER_USER_ID}/${id}`)
  return { ...data, archivos: archivos?.length ?? 0 }
}

async function entrar(page: Page) {
  await page.goto('/entrar')
  await page.getByRole('button', { name: 'Iniciar sesión' }).click()
  const form = page.locator('form').filter({ hasText: 'Hola de nuevo' })
  await form.getByPlaceholder('tu@correo.com').fill(E2E.CUSTOMER_EMAIL)
  await form.getByPlaceholder('Tu contraseña').fill(E2E.PASSWORD)
  await form.locator('button[type="submit"]').click()
  await page.waitForURL((url) => !url.pathname.startsWith('/entrar'), { timeout: 20_000 })
}

const NUMERO = '999888777'
/** A quién pagar: el monto, el número, el QR y la orden de hacerlo. */
const cuenta = (page: Page) => [
  page.getByText('Transfiere exacto'),
  page.getByText(NUMERO),
  page.getByAltText('QR de Yape'),
  page.getByText('Paga ahora'),
]
async function conCuenta(page: Page) {
  for (const parte of cuenta(page)) await expect(parte).toBeVisible({ timeout: 15_000 })
}
async function sinCuenta(page: Page) {
  for (const parte of cuenta(page)) await expect(parte).toHaveCount(0)
}
const enDuda = (page: Page) => page.getByText('Si ya transferiste, no lo hagas de nuevo')

async function elegirYEnviar(page: Page, boton = 'Enviar mi comprobante') {
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'yape.png', mimeType: 'image/png', buffer: PNG_1X1 })
  await page.getByRole('button', { name: boton }).click()
}

/** Envía la captura, espera a que se pierda la respuesta y comprueba, antes que nada, que no se ve a quién pagar. */
async function enviarSinRespuesta(page: Page, boton?: string, peticion = '/prepay-proof') {
  const perdida = page.waitForEvent('requestfailed', (r) => r.url().includes(peticion))
  await elegirYEnviar(page, boton)
  await perdida
  await sinCuenta(page)
}
const cortar = (route: Route) => route.abort('connectionreset')
/** El servidor la atiende y lo que se pierde es su respuesta. */
async function perderRespuesta(route: Route) {
  await route.fetch()
  await cortar(route)
}

/** El negocio rechaza la captura que tiene en revisión, con la función de verdad. */
async function rechazar(id: string) {
  const { data, error } = await db.rpc('validate_order', {
    p_order_id: id,
    p_actor_user_id: E2E.BUSINESS_USER_ID,
    p_actor_role: 'business',
    p_pass: false,
    p_reason: 'No se ve el pago',
    p_reason_code: 'invalid_proof',
  })
  expect(error).toBeNull()
  expect(data).toMatchObject({ ok: true })
}

/** «Todavía no pagué» se puede tocar: no queda debajo de la barra fija. */
async function salidaALaVista(page: Page, barra: string) {
  const salida = await page.getByRole('button', { name: 'Todavía no pagué' }).boundingBox()
  const boton = await page.getByRole('button', { name: barra }).boundingBox()
  expect((salida?.y ?? 9999) + (salida?.height ?? 0)).toBeLessThan((boton?.y ?? 0) - 12)
}

async function foto(page: Page, nombre: string) {
  const carpeta = process.env.CAPTURAS
  if (!carpeta) return
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: `${carpeta}/web-captura-${nombre}.png` })
}

/** La cuenta de cobro del local, con QR; la que hubiera se repone al terminar. */
const COBRO = { business_id: E2E.BUSINESS_ID, slot: 1 }
let cobroPrevio: Record<string, unknown> | null = null
test.beforeEach(async () => {
  const previo = await db.from('business_payment_qrs').select().match(COBRO).maybeSingle()
  cobroPrevio = previo.data
  const { error } = await db.from('business_payment_qrs').upsert(
    {
      ...COBRO,
      wallet: 'yape',
      account_number: NUMERO,
      account_name: 'La Florencia',
      qr_url: '/icon-192x192.png',
    },
    { onConflict: 'business_id,slot' },
  )
  if (error) throw new Error(`no se pudo sembrar el QR: ${error.message}`)
})

test.afterEach(async () => {
  if (cobroPrevio) await db.from('business_payment_qrs').upsert(cobroPrevio)
  else await db.from('business_payment_qrs').delete().match(COBRO)
  while (sembrados.length) await borrar(sembrados.pop() as string)
})

test('manda el plazo del servidor, con el celular 20 minutos adelantado: al acabarse deja de enseñar a quién pagar, sin recargar', async ({
  page,
}) => {
  test.slow()
  const { id, shortId } = await pedidoEsperandoPago()
  await entrar(page)
  await page.goto(`/pedido/${shortId}`)
  await conCuenta(page)
  // Lo que le dice el servidor a su dueño. La base sigue esperando el pago, así que nadie lo cancela.
  let vence: number | null = null
  await page.route(`**/api/v1/customer/orders/${id}`, async (route) => {
    const response = await route.fetch()
    const { data } = await response.json()
    // Con el pedido ya cancelado no hay plazo que cambiar.
    if (vence === null || !data?.currentWait) return route.fulfill({ response })
    const remainingSeconds = Math.max(0, Math.ceil((vence - Date.now()) / 1000))
    await route.fulfill({
      response,
      json: { data: { ...data, currentWait: { ...data.currentWait, remainingSeconds } } },
    })
  })
  await page.addInitScript(() => {
    const real = Date.now.bind(Date)
    Date.now = () => real() + 20 * 60_000
  })
  await page.reload()
  await conCuenta(page)
  await expect(page.getByText('Tiempo para pagar')).toBeVisible()
  await expect(page.getByText('Procesando…')).toHaveCount(0)

  // Con todo ya en pantalla: quedan 20 segundos.
  vence = Date.now() + 20_000
  const vencio = page.getByRole('heading', { name: 'Se acabó el tiempo para pagar' })
  await expect(vencio).toBeVisible({ timeout: 45_000 })
  await sinCuenta(page)
  await expect(page.getByText('Estamos revisando en qué quedó tu pedido.')).toBeVisible()
  await expect(page.getByText('te toca pagar')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /subir/i })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Si ya pagaste, escríbenos' })).toBeVisible()
  await foto(page, '7-vencido')

  // El servidor da más tiempo, y luego lo cancela.
  vence = Date.now() + 10 * 60_000
  await conCuenta(page)
  await expect(vencio).toHaveCount(0)
  await db
    .from('orders')
    .update({
      status: 'cancelled',
      cancel_reason: 'prepay_timeout',
      cancelled_at: new Date().toISOString(),
    })
    .eq('id', id)
  await expect(page.getByText('no recibimos tu comprobante a tiempo')).toBeVisible({
    timeout: 15_000,
  })
})

const YA_NO_ESPERA = 'Tu pedido ya no está esperando el pago. Estamos actualizando su estado.'

for (const { caso, cambio, publico } of [
  {
    caso: 'otro aparato mandó la captura y el seguimiento público va atrás',
    cambio: { status: 'validando', proof_attempt: 1 },
    publico: 'atrasado',
  },
  {
    caso: 'se canceló y el seguimiento público falla',
    cambio: { status: 'cancelled', cancel_reason: 'customer_cancelled' },
    publico: 'caido',
  },
] as const) {
  test(`${caso}: el número y el QR se retiran y no vuelven`, async ({ page }) => {
    const { id, shortId } = await pedidoEsperandoPago()
    await entrar(page)
    let viejo: string | null = null
    let congelado = false
    await page.route(PEDIDO, async (route) => {
      if (congelado && publico === 'caido') return cortar(route)
      if (congelado && viejo) return route.fulfill({ contentType: 'application/json', body: viejo })
      const response = await route.fetch()
      viejo = await response.text()
      await route.fulfill({ response })
    })
    await page.goto(`/pedido/${shortId}`)
    await conCuenta(page)

    // Sin poder preguntar no se sabe nada: a quién pagar sigue ahí.
    const propio = `**/api/v1/customer/orders/${id}`
    await page.route(propio, cortar)
    congelado = true
    await page.waitForEvent('requestfailed', {
      predicate: (r) => r.url().endsWith(`/customer/orders/${id}`),
      timeout: 40_000,
    })
    await conCuenta(page)

    const { error } = await db
      .from('orders')
      .update({
        ...cambio,
        ...(cambio.status === 'cancelled' ? { cancelled_at: new Date().toISOString() } : {}),
      })
      .eq('id', id)
    expect(error).toBeNull()
    await page.unroute(propio)
    await expect(page.getByText(YA_NO_ESPERA)).toBeVisible({ timeout: 40_000 })
    await sinCuenta(page)
    await foto(page, `8-ya-no-espera-${publico}`)

    // Tampoco si después vuelve a fallar la lectura que lo dijo.
    await page.route(propio, cortar)
    await page.waitForTimeout(12_000)
    await sinCuenta(page)
    await expect(page.getByText(YA_NO_ESPERA)).toBeVisible()
  })
}

test('la petición de confirmar se pierde: ni el número ni el QR vuelven, y el reintento entra', async ({
  page,
  context,
}) => {
  const { id, shortId } = await pedidoEsperandoPago()
  await entrar(page)
  await page.goto(`/pedido/${shortId}`)
  await conCuenta(page)
  await foto(page, '1-antes-de-enviar')
  const otraPestana = await context.newPage()
  await otraPestana.goto(`/pedido/${shortId}`)
  await conCuenta(otraPestana)

  await page.route(CONFIRMAR, cortar)
  await enviarSinRespuesta(page)
  await expect(page.getByText('No sabemos si llegó tu captura')).toBeVisible()
  // También con la foto elegida.
  await salidaALaVista(page, 'Volver a enviar la captura')
  await expect(page.getByRole('link', { name: /Escríbenos/ })).toHaveCount(1)
  await foto(page, '2-respuesta-perdida')
  await sinCuenta(otraPestana)

  // La portada tampoco invita a pagar.
  await otraPestana.goto('/')
  await expect(otraPestana.getByText('Sube tu captura')).toBeVisible()
  await expect(otraPestana.getByText('Falta tu pago')).toHaveCount(0)
  await otraPestana.close()

  // Recargar no la olvida.
  await page.reload()
  await expect(enDuda(page)).toBeVisible()
  await sinCuenta(page)
  await salidaALaVista(page, 'Subir captura')
  await foto(page, '3-al-recargar')

  // Y sigue siendo el primer intento.
  await page.unroute(CONFIRMAR)
  await elegirYEnviar(page)
  await expect(page.getByText('Verificando tu pago…')).toBeVisible()
  expect(await leer(id)).toMatchObject({ status: 'validando', proof_attempt: 1 })
})

test('el servidor la recibió y se perdió su respuesta: reintentar no gasta otro intento', async ({
  page,
}) => {
  const { id, shortId } = await pedidoEsperandoPago()
  await entrar(page)
  await page.goto(`/pedido/${shortId}`)
  await conCuenta(page)

  // Tampoco se puede leer el pedido: así el teléfono no se entera de que ya está en revisión.
  let sinRed = true
  await page.route(PEDIDO, (r) => (sinRed ? r.abort() : r.continue()))
  // Primero se pierde la respuesta de la subida, con el archivo ya guardado.
  await page.route(SUBIR, perderRespuesta)
  const rutas: string[] = []
  await page.route(CONFIRMAR, async (route) => {
    rutas.push(route.request().postDataJSON().path)
    await perderRespuesta(route)
  })
  await enviarSinRespuesta(page, undefined, '/payment-proofs/')
  await expect(page.getByText(/No pudimos enviarlo: revisa tu conexión/)).toBeVisible()
  expect(await leer(id)).toMatchObject({ status: 'awaiting_payment', archivos: 1 })

  // Ahora la de confirmar: el servidor sí la registró.
  await page.unroute(SUBIR)
  const reintentar = page.getByRole('button', { name: 'Volver a enviar la captura' })
  await reintentar.click()
  await expect(page.getByText('No sabemos si llegó tu captura')).toBeVisible()
  await sinCuenta(page)
  expect(await leer(id)).toMatchObject({ status: 'validando', proof_attempt: 1 })

  await page.unroute(CONFIRMAR)
  const respuesta = page.waitForResponse(
    (r) => r.url().endsWith('/prepay-proof') && r.request().method() === 'POST',
  )
  await reintentar.click()
  const repetida = await respuesta
  expect(repetida.status()).toBe(200)
  expect(repetida.request().postDataJSON().path).toBe(rutas[0])
  await expect(
    page.getByText('Recibimos tu comprobante. El negocio lo está revisando.'),
  ).toBeVisible()
  expect(await leer(id)).toMatchObject({ status: 'validando', proof_attempt: 1, archivos: 1 })

  sinRed = false
  await expect(page.getByText('Verificando tu pago…')).toBeVisible({ timeout: 15_000 })
})

test('«Todavía no pagué» vuelve a enseñar cómo pagar, y el rechazo de esa captura también', async ({
  page,
}) => {
  const { id, shortId } = await pedidoEsperandoPago()
  await entrar(page)
  await page.goto(`/pedido/${shortId}`)
  await page.route(CONFIRMAR, cortar)
  await conCuenta(page)
  await enviarSinRespuesta(page)
  await page.getByRole('button', { name: 'Todavía no pagué' }).click()
  await conCuenta(page)
  await page.reload()
  await conCuenta(page)

  // Otra captura en duda que el negocio sí recibió y rechazó: toca el segundo intento, como siempre.
  await page.unroute(CONFIRMAR)
  await page.route(PEDIDO, cortar)
  await page.route(CONFIRMAR, perderRespuesta)
  await enviarSinRespuesta(page)
  await rechazar(id)
  await sinCuenta(page)
  await page.unroute(PEDIDO)
  await expect(page.getByText('Tu comprobante no fue válido.')).toBeVisible({ timeout: 15_000 })
  await conCuenta(page)
  await foto(page, '4-segundo-intento')
  await page.goto('/')
  await expect(page.getByText('Falta tu pago')).toBeVisible()
})

test('el rechazo de la captura que envió otro aparato no levanta la duda de este', async ({
  page,
  browser,
  baseURL,
}) => {
  const { id, shortId } = await pedidoEsperandoPago()
  await entrar(page)
  await page.goto(`/pedido/${shortId}`)
  await conCuenta(page)
  const otro = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } })
  try {
    const suPagina = await otro.newPage()
    await entrar(suPagina)
    await suPagina.goto(`/pedido/${shortId}`)
    await conCuenta(suPagina)

    // Este no llega a saber de la captura del otro hasta que ya está rechazada.
    await page.route(CONFIRMAR, cortar)
    await enviarSinRespuesta(page)
    await page.route(PEDIDO, cortar)
    await elegirYEnviar(suPagina)
    await expect(suPagina.getByText('Verificando tu pago…')).toBeVisible()
    await rechazar(id)
    await conCuenta(suPagina)

    // Con la pantalla abierta: la lee ya rechazada.
    await page.unroute(PEDIDO)
    const leida = await page.waitForResponse(
      async (r) => r.url().includes('/public/orders/') && (await r.json()).proofAttempt === 1,
      { timeout: 15_000 },
    )
    expect(leida.ok()).toBe(true)
    // Un respiro para que se pinte: si algo volviera, volvería aquí.
    await page.waitForTimeout(500)
    await sinCuenta(page)
    await expect(enDuda(page)).toBeVisible()
    await foto(page, '5-rechazo-de-otro-aparato')

    await page.reload()
    await expect(enDuda(page)).toBeVisible()
    await sinCuenta(page)

    // Lo que envíe ahora es el segundo intento.
    await page.unroute(CONFIRMAR)
    await elegirYEnviar(page)
    await expect(page.getByText('Verificando tu pago…')).toBeVisible()
    expect(await leer(id)).toMatchObject({ status: 'validando', proof_attempt: 2 })
  } finally {
    await otro.close()
  }
})

test('la primera lectura de a quién pagar falla: no manda pagar, y aparece sola', async ({
  page,
}) => {
  const { shortId } = await pedidoEsperandoPago()
  await entrar(page)
  let sinRed = true
  await page.route('**/customer/orders/*/prepay-info', (r) => (sinRed ? cortar(r) : r.continue()))
  await page.goto(`/pedido/${shortId}`)
  await expect(page.getByText('No pudimos cargar los datos para pagar.')).toBeVisible()
  await sinCuenta(page)
  await expect(page.getByRole('link', { name: /Escríbenos/ })).toHaveCount(1)
  await foto(page, '5-sin-datos-para-pagar')
  sinRed = false
  await conCuenta(page)
  await expect(page.getByText('No pudimos cargar los datos para pagar.')).toHaveCount(0)
})

for (const { caso, cambio, titulo, cuerpo, ayuda, foto: nombre } of [
  {
    caso: 'pago único confirmado y cancelado por el restaurante',
    cambio: {
      payment_intent: 'pending_yape',
      payment_verified_at: '2026-12-27T01:00:00Z',
      cancel_reason: 'business_cancelled',
    },
    titulo: 'El restaurante canceló tu pedido',
    cuerpo: /Como ya habías enviado tu pago, escríbenos por WhatsApp para coordinarlo\./,
  },
  {
    caso: 'captura enviada que nadie revisó a tiempo',
    cambio: {
      comprobante_prepago_url: 'x/y/attempt-1-1.jpg',
      proof_attempt: 1,
      payment_proof_status: 'pending',
      // Se calcula al cargar el archivo: con un margen corto, una tanda larga lo dejaba antes de `awaiting_payment_at`.
      validating_at: new Date(Date.now() + 86_400_000).toISOString(),
      cancel_reason: 'prepay_timeout',
    },
    titulo: 'No se revisó tu pago a tiempo',
    cuerpo: /No se pudo revisar tu pago a tiempo\. Comunícate con Tindivo y revisamos tu caso\./,
  },
  {
    caso: 'el restaurante canceló y no consta si pagó',
    foto: 'business_cancelled-sin-constancia',
    cambio: { cancel_reason: 'business_cancelled' },
    titulo: 'El restaurante canceló tu pedido',
    cuerpo:
      /^Lamentablemente el restaurante no pudo tomar tu pedido\. Puedes pedir en otro momento\.$/,
  },
  {
    caso: 'se venció el plazo de pago sin captura',
    foto: 'prepay_timeout-sin-constancia',
    cambio: { cancel_reason: 'prepay_timeout' },
    titulo: 'Se acabó el tiempo para pagar',
    cuerpo: /no recibimos tu comprobante a tiempo/,
    ayuda: 'Si ya pagaste, escríbenos',
  },
]) {
  test(`cancelado: ${caso}`, async ({ page }) => {
    const { id, shortId } = await pedidoEsperandoPago()
    const { error } = await db
      .from('orders')
      .update({ ...cambio, status: 'cancelled', cancelled_at: new Date().toISOString() })
      .eq('id', id)
    expect(error).toBeNull()
    await entrar(page)
    await page.goto(`/pedido/${shortId}`)
    await expect(page.getByText(titulo)).toBeVisible()
    await expect(page.getByText(cuerpo)).toBeVisible()
    await expect(page.getByText(/se te cobró|sin costo/)).toHaveCount(0)
    const enlace = page.getByRole('link', { name: ayuda ?? 'Escríbenos' })
    await expect(enlace).toHaveAttribute('href', new RegExp(`^https://wa\\.me/.+${shortId}$`))
    if (ayuda) expect((await enlace.boundingBox())?.height).toBeGreaterThanOrEqual(48)
    await foto(page, `6-cancelado-${nombre ?? cambio.cancel_reason}`)
  })
}
