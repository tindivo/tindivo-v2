/**
 * LA CAPTURA DEL PAGO ADELANTADO CUYA RESPUESTA SE PIERDE (2026-12-26).
 *
 * Quien tocó enviar su captura quizá ya transfirió. Si la respuesta se pierde, la pantalla no puede volver a enseñarle el
 * número ni el QR del negocio, tampoco al recargar; sí le deja enviarla otra vez sin gastar otro intento.
 *
 * Con la API, la base y Storage reales: lo único fingido es el corte. El pedido se siembra ya aceptado
 * (`awaiting_payment`), como en `comprobante-real.spec.ts`. Con `CAPTURAS=<carpeta>` guarda cómo se ve cada paso.
 */
import { expect, type Page, test } from '@playwright/test'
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

const cuenta = (page: Page) => page.getByText('Transfiere exacto')
const enDuda = (page: Page) => page.getByText('Si ya transferiste, no lo hagas de nuevo')

async function elegirYEnviar(page: Page, boton = 'Enviar mi comprobante') {
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'yape.png', mimeType: 'image/png', buffer: PNG_1X1 })
  await page.getByRole('button', { name: boton }).click()
}

async function foto(page: Page, nombre: string) {
  const carpeta = process.env.CAPTURAS
  if (!carpeta) return
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: `${carpeta}/web-captura-${nombre}.png` })
}

test.afterEach(async () => {
  while (sembrados.length) await borrar(sembrados.pop() as string)
})

test('la petición de confirmar se pierde: ni el número ni el QR vuelven, y el reintento entra', async ({
  page,
  context,
}) => {
  const { id, shortId } = await pedidoEsperandoPago()
  await entrar(page)
  await page.goto(`/pedido/${shortId}`)
  await expect(cuenta(page)).toBeVisible()
  await foto(page, '1-antes-de-enviar')
  const otraPestana = await context.newPage()
  await otraPestana.goto(`/pedido/${shortId}`)
  await expect(cuenta(otraPestana)).toBeVisible()

  await page.route(CONFIRMAR, (route) => route.abort('connectionreset'))
  await elegirYEnviar(page)
  await expect(page.getByText('No sabemos si llegó tu captura')).toBeVisible()
  await expect(cuenta(page)).toHaveCount(0)
  await expect(page.getByText('Paga ahora')).toHaveCount(0)
  await foto(page, '2-respuesta-perdida')
  await expect(cuenta(otraPestana)).toHaveCount(0)

  // La portada tampoco invita a pagar.
  await otraPestana.goto('/')
  await expect(otraPestana.getByText('Sube tu captura')).toBeVisible()
  await expect(otraPestana.getByText('Falta tu pago')).toHaveCount(0)
  await otraPestana.close()

  // Recargar no la olvida.
  await page.reload()
  await expect(enDuda(page)).toBeVisible()
  await expect(cuenta(page)).toHaveCount(0)
  // Cabe entera, sin quedar debajo de la barra fija.
  const salida = await page.getByRole('button', { name: 'Todavía no pagué' }).boundingBox()
  const barra = await page.getByRole('button', { name: 'Subir captura' }).boundingBox()
  expect((salida?.y ?? 0) + (salida?.height ?? 0)).toBeLessThan(barra?.y ?? 0)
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
  await expect(cuenta(page)).toBeVisible()

  // Tampoco se puede leer el pedido: así el teléfono no se entera de que ya está en revisión.
  let sinRed = true
  await page.route('**/api/v1/public/orders/**', (r) => (sinRed ? r.abort() : r.continue()))
  // Primero se pierde la respuesta de la subida, con el archivo ya guardado.
  await page.route(SUBIR, async (route) => {
    await route.fetch()
    await route.abort('connectionreset')
  })
  const rutas: string[] = []
  await page.route(CONFIRMAR, async (route) => {
    rutas.push(route.request().postDataJSON().path)
    await route.fetch()
    await route.abort('connectionreset')
  })
  await elegirYEnviar(page)
  await expect(page.getByText(/No pudimos enviarlo: revisa tu conexión/)).toBeVisible()
  expect(await leer(id)).toMatchObject({ status: 'awaiting_payment', archivos: 1 })
  await expect(cuenta(page)).toHaveCount(0)

  // Ahora la de confirmar: el servidor sí la registró.
  await page.unroute(SUBIR)
  const reintentar = page.getByRole('button', { name: 'Volver a enviar la captura' })
  await reintentar.click()
  await expect(page.getByText('No sabemos si llegó tu captura')).toBeVisible()
  await expect(cuenta(page)).toHaveCount(0)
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

test('«Todavía no pagué» vuelve a enseñar cómo pagar, y un rechazo también', async ({ page }) => {
  const { id, shortId } = await pedidoEsperandoPago()
  await entrar(page)
  await page.goto(`/pedido/${shortId}`)
  await page.route(CONFIRMAR, (route) => route.abort('connectionreset'))
  await expect(cuenta(page)).toBeVisible()
  await elegirYEnviar(page)
  await expect(enDuda(page)).toBeVisible()
  await page.getByRole('button', { name: 'Todavía no pagué' }).click()
  await expect(cuenta(page)).toBeVisible()
  await page.reload()
  await expect(cuenta(page)).toBeVisible()

  // Otra captura en duda que el negocio sí vio y rechazó: toca el segundo intento, como siempre.
  await elegirYEnviar(page)
  await expect(enDuda(page)).toBeVisible()
  const { error } = await db.from('orders').update({ proof_attempt: 1 }).eq('id', id)
  expect(error).toBeNull()
  await expect(page.getByText('Tu comprobante no fue válido.')).toBeVisible({ timeout: 15_000 })
  await expect(cuenta(page)).toBeVisible()
  await foto(page, '4-segundo-intento')
})
