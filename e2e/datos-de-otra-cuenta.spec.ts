/**
 * DOS PESTAÑAS, Y EN UNA CAMBIA LA CUENTA (CA-ACC-13, 2026-12-28).
 *
 * La que queda abierta detrás no puede seguir enseñando el celular, la dirección, el historial ni la captura del pago de
 * quien ya no está, con sus cookies compartidas de verdad. Con la API, la base y Storage reales: solo se retrasa, en una
 * prueba, lo que el servidor contesta. Con `CAPTURAS=<carpeta>` guarda cómo se ve.
 */
import { execFileSync } from 'node:child_process'
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { E2E } from '../apps/api/scripts/e2e-fixtures.ts'

const LOCAL_URL = 'http://127.0.0.1:54321'
const SERVICE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'
const db = createClient(LOCAL_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const [A, B] = E2E.CUSTOMERS as unknown as { userId: string; email: string }[]
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const NOTA = 'Es el portón azul'
const SESION = /^tindivo-customer-auth/
/** Sin tocar la pestaña de atrás: lo que tarda como mucho en enterarse, con margen para cargar lo de ahora. */
const SOLA = { timeout: 6_000 }
let pedido = { shortId: '', ruta: '' }

test.use({ viewport: { width: 360, height: 800 }, permissions: ['notifications'] })

test.beforeAll(async () => {
  execFileSync('pnpm', ['db:seed:e2e'], { stdio: 'pipe', shell: true })
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const shortId = Array.from(
    { length: 8 },
    () => letras[Math.floor(Math.random() * letras.length)],
  ).join('')
  const { data, error } = await db
    .from('orders')
    .insert({
      business_id: E2E.BUSINESS_ID,
      customer_user_id: A.userId,
      short_id: shortId,
      customer_phone: '+51999000333',
      customer_notes: NOTA,
      order_amount: 50,
      delivery_fee: 3,
      payment_intent: 'prepaid',
      status: 'validando',
      validation_context: 'proof',
      proof_attempt: 1,
    })
    .select('id')
    .single()
  if (error || !data) throw new Error(`no se pudo sembrar el pedido: ${error?.message}`)
  const ruta = `${A.userId}/${data.id}/attempt-1-${Date.now()}.png`
  const subida = await db.storage
    .from('payment-proofs')
    .upload(ruta, PNG_1X1, { contentType: 'image/png' })
  expect(subida.error).toBeNull()
  const puesta = await db.from('orders').update({ comprobante_prepago_url: ruta }).eq('id', data.id)
  expect(puesta.error).toBeNull()
  pedido = { shortId, ruta }
})
test.afterAll(async () => {
  if (pedido.ruta) await db.storage.from('payment-proofs').remove([pedido.ruta])
  execFileSync('pnpm', ['db:seed:e2e:clean'], { stdio: 'pipe', shell: true })
})

const conSesion = async (contexto: BrowserContext) =>
  (await contexto.cookies()).some((c) => SESION.test(c.name))

async function entrar(page: Page, email: string) {
  await page.goto('/entrar')
  await page.getByRole('button', { name: 'Iniciar sesión' }).click()
  const form = page.locator('form').filter({ hasText: 'Hola de nuevo' })
  await form.getByPlaceholder('tu@correo.com').fill(email)
  await form.getByPlaceholder('Tu contraseña').fill(E2E.PASSWORD)
  await form.locator('button[type="submit"]').click()
  await page.waitForURL((url) => !url.pathname.startsWith('/entrar'), { timeout: 20_000 })
  await expect.poll(() => conSesion(page.context())).toBe(true)
}

/** A cierra sesión en la otra pestaña, con el botón. */
async function saleA(pestana: Page) {
  await pestana.goto('/cuenta')
  await pestana.getByRole('button', { name: /Cerrar sesión$/ }).click()
  await expect.poll(() => conSesion(pestana.context())).toBe(false)
}

/** B entra sin que A salga, como al volver de Google: las cookies las escribe el servidor y auth-js no se entera. */
async function entraB(browser: Browser, contexto: BrowserContext, origen: string) {
  const aparte = await browser.newContext({ baseURL: origen })
  await entrar(await aparte.newPage(), B.email)
  const suyas = (await aparte.cookies()).filter((c) => SESION.test(c.name))
  await aparte.close()
  await contexto.addCookies(suyas)
}

async function foto(page: Page, nombre: string) {
  const carpeta = process.env.CAPTURAS
  if (carpeta) await page.screenshot({ path: `${carpeta}/${nombre}.png` })
}

test('A sale en una pestaña: Cuenta, Historial y el pedido se vacían en las otras', async ({
  context,
  page: otra,
}) => {
  await entrar(otra, A.email)
  const cuenta = await context.newPage()
  await cuenta.goto('/cuenta')
  await expect(cuenta.getByText(A.email)).toBeVisible()
  const historial = await context.newPage()
  await historial.goto('/pedidos')
  await expect(historial.locator(`a[href="/pedido/${pedido.shortId}"]`).first()).toBeVisible()
  const seguimiento = await context.newPage()
  await seguimiento.goto(`/pedido/${pedido.shortId}`)
  await expect(seguimiento.getByText(NOTA)).toBeVisible()
  const captura = seguimiento.locator('img[src*="payment-proofs"]')
  await expect(captura.first()).toBeVisible()
  await foto(seguimiento, 'seguimiento-antes')

  await saleA(otra)
  await expect(cuenta).toHaveURL(/\/entrar\?next=\/cuenta/, SOLA)
  await expect(historial).toHaveURL(/\/entrar\?next=\/pedidos/, SOLA)
  await expect(captura).toHaveCount(0, SOLA)
  await expect(seguimiento.getByText(NOTA)).toHaveCount(0)
  await expect(seguimiento.getByText(pedido.shortId).first()).toBeVisible()
  for (const p of [cuenta, historial]) await expect(p.getByText(A.email)).toHaveCount(0)
  await foto(seguimiento, 'seguimiento-despues')
})

test('salir de todos los equipos sin poder apagar los avisos: se dice y se queda hasta que lo lea', async ({
  page,
}) => {
  await entrar(page, A.email)
  await page.goto('/cuenta')
  await expect(page.getByText(A.email)).toBeVisible()
  let bajas = 0
  await page.route('**/push/subscriptions', async (route) => {
    if (route.request().method() !== 'DELETE') return route.continue()
    bajas += 1
    await route.fulfill({ status: 500, json: { code: 'internal_error', title: 'x', status: 500 } })
  })
  page.on('dialog', (d) => d.accept())
  await page.getByRole('button', { name: /cerrar sesión en todos los dispositivos/ }).click()
  await expect(
    page.getByText(
      'Cerramos tu sesión, pero no pudimos apagar los avisos en todos tus equipos. Entra de nuevo e inténtalo otra vez.',
      { exact: true },
    ),
  ).toBeInViewport()
  expect(bajas).toBeGreaterThan(0)
  expect(await conSesion(page.context())).toBe(false)
  await expect(page.getByText(A.email)).toHaveCount(0)
  await foto(page, 'avisos-sin-apagar')
  // Sin plazo: más que lo que tarda la pestaña en enterarse de que ya no hay cuenta.
  await page.waitForTimeout(4_000)
  const boton = page.getByRole('link', { name: 'Entrar', exact: true })
  await expect(boton).toBeInViewport()
  expect((await boton.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48)
  await boton.click()
  await expect(page).toHaveURL(/\/entrar\?next=(\/|%2F)cuenta/)
})

test('B entra sin que A salga: Cuenta pasa a la suya, y lo de A que llega tarde no se ve', async ({
  browser,
  context,
  page: cuenta,
}) => {
  await entrar(cuenta, A.email)
  await cuenta.goto('/cuenta')
  await expect(cuenta.getByText(A.email)).toBeVisible()
  const seguimiento = await context.newPage()
  await seguimiento.goto(`/pedido/${pedido.shortId}`)
  await expect(seguimiento.getByText(NOTA)).toBeVisible()

  let soltar = () => {}
  const espera = new Promise<void>((r) => {
    soltar = r
  })
  let retenidas = 0
  const historial = await context.newPage()
  await historial.route('**/rest/v1/orders**', async (route) => {
    retenidas += 1
    const deA = await route.fetch()
    await espera
    await route.fulfill({ response: deA })
  })
  await historial.goto('/pedidos')
  await expect.poll(() => retenidas).toBeGreaterThan(0)

  await entraB(browser, context, new URL(cuenta.url()).origin)
  await expect(cuenta.getByText(B.email)).toBeVisible(SOLA)
  await expect(cuenta.getByText(A.email, { exact: true })).toHaveCount(0)
  await foto(cuenta, 'cuenta-de-b')
  await expect(seguimiento.getByText(NOTA)).toHaveCount(0, SOLA)
  await expect(seguimiento.locator('img[src*="payment-proofs"]')).toHaveCount(0)

  soltar()
  await historial.waitForTimeout(1_500)
  await expect(historial.locator(`a[href="/pedido/${pedido.shortId}"]`)).toHaveCount(0)
})
