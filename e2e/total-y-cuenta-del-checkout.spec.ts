/**
 * EL TOTAL QUE CAMBIÓ Y LA CUENTA QUE NO ES (2026-12-26).
 *
 * El botón dice «Confirmar pedido · S/ 45» y, con la página abierta, se acaba el envío gratis: no se crea un pedido de
 * S/ 47 que nadie confirmó (CA-CHK-18). Y con una hoja abierta, lo que se guarda va a la cuenta de quien la abrió o a
 * ninguna (CA-ACC-12).
 *
 * Con la API y la base reales. Lo único fingido es el SMS. Con `CAPTURAS=<carpeta>` guarda cómo se ve cada paso.
 */
import { execFileSync } from 'node:child_process'
import { type Browser, expect, type Page, test } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { E2E } from '../apps/api/scripts/e2e-fixtures.ts'

const LOCAL_URL = 'http://127.0.0.1:54321'
const SERVICE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'
const db = createClient(LOCAL_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const [A, B] = E2E.CUSTOMERS as unknown as { userId: string; email: string }[]
const NO_SE_ENVIO = 'No se envió: entró otra cuenta. Entra con la tuya.'
const LANZAMIENTO = { key: 'promo_free_delivery' }
let lanzamiento: { active?: boolean } | null = null

test.use({
  viewport: { width: 360, height: 800 },
  geolocation: { latitude: -9.151, longitude: -78.28 },
  permissions: ['geolocation', 'notifications'],
})

const bien = ({ error }: { error: { message: string } | null }) => expect(error).toBeNull()

/** El envío gratis de ESTE plato. La del lanzamiento se apaga: con ella el envío sería cero igual. */
async function envioGratis(hasta: string | null) {
  bien(
    await db.from('menu_items').update({ free_delivery_until: hasta }).eq('id', E2E.ITEM_POLLO_ID),
  )
}

test.beforeAll(async () => {
  execFileSync('pnpm', ['db:seed:e2e'], { stdio: 'pipe', shell: true })
  const { data } = await db.from('app_settings').select('value').match(LANZAMIENTO).maybeSingle()
  lanzamiento = data?.value ?? null
  if (lanzamiento) {
    bien(
      await db
        .from('app_settings')
        .update({ value: { ...lanzamiento, active: false } })
        .match(LANZAMIENTO),
    )
  }
})
test.afterAll(async () => {
  await envioGratis(null)
  if (lanzamiento) {
    bien(await db.from('app_settings').update({ value: lanzamiento }).match(LANZAMIENTO))
  }
  execFileSync('pnpm', ['db:seed:e2e:clean'], { stdio: 'pipe', shell: true })
})

async function entrar(page: Page, email: string) {
  await page.goto('/entrar')
  await page.getByRole('button', { name: 'Iniciar sesión' }).click()
  const form = page.locator('form').filter({ hasText: 'Hola de nuevo' })
  await form.getByPlaceholder('tu@correo.com').fill(email)
  await form.getByPlaceholder('Tu contraseña').fill(E2E.PASSWORD)
  await form.locator('button[type="submit"]').click()
  await page.waitForURL((url) => !url.pathname.startsWith('/entrar'), { timeout: 20_000 })
  await expect
    .poll(async () =>
      (await page.context().cookies()).some((c) => c.name.startsWith('tindivo-customer-auth')),
    )
    .toBe(true)
}

/** La sesión que deja en este navegador otra persona que entra: las cookies de un inicio de sesión de verdad. */
async function entraLaOtra(browser: Browser, page: Page) {
  const aparte = await browser.newContext({ baseURL: new URL(page.url()).origin })
  const otra = await aparte.newPage()
  await entrar(otra, B.email)
  const suyas = (await aparte.cookies()).filter((c) => c.name.startsWith('tindivo-customer-auth'))
  await aparte.close()
  await page.context().clearCookies({ name: /^tindivo-customer-auth/ })
  await page.context().addCookies(suyas)
}

/** Entre que entra la otra y la hoja se retira sola (CA-ACC-13) puede pasar un segundo: tocar en ese hueco tampoco vale. */
async function guardarSiSeDeja(page: Page) {
  const guardar = page.getByRole('button', { name: 'Guardar cambios' })
  await guardar.click({ timeout: 1_000 }).catch(() => {})
}

async function irAlCheckout(page: Page) {
  await page.goto(`/negocio/${E2E.BUSINESS_ID}`)
  await page.getByText(E2E.ITEM_POLLO_NAME).first().click()
  await page.getByRole('button', { name: /^Agregar ·/ }).click()
  await page.getByRole('button', { name: /Ver mi bolsa/ }).click()
  await page.getByRole('button', { name: 'Ir a pagar' }).last().click()
  await page.waitForURL(/checkout/)
  await expect(page.getByText('¿Cómo pagas?')).toBeVisible()
}

async function pedidosDe(userId: string) {
  const { data } = await db
    .from('orders')
    .select('short_id, order_amount, delivery_fee, client_pays_with')
    .eq('customer_user_id', userId)
  return data ?? []
}
async function libretas() {
  const { data } = await db
    .from('customer_addresses')
    .select('id, user_id, line, reference')
    .in('user_id', [A.userId, B.userId])
    .order('id')
  return data
}

async function foto(page: Page, nombre: string) {
  const carpeta = process.env.CAPTURAS
  if (!carpeta) return
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${carpeta}/despues-web-${nombre}.png` })
}

/**
 * El botón se ve entero en 360 de ancho y mide al menos 48 de alto. Se vuelve a medir si no está: el aviso de la hoja se
 * cambia por el de toda la pantalla en cuanto la pestaña se entera de que entró otra.
 */
async function seTocaBien(page: Page, nombre: string) {
  await expect(async () => {
    const caja = await page.getByRole('button', { name: nombre }).boundingBox()
    expect(caja?.height ?? 0).toBeGreaterThanOrEqual(48)
    expect(caja?.x ?? -1).toBeGreaterThanOrEqual(0)
    expect((caja?.x ?? 0) + (caja?.width ?? 999)).toBeLessThanOrEqual(360)
  }).toPass({ timeout: 5_000 })
}

/** Primero se lee qué pasó y debajo está el botón: los dos a la vista, sin bajar. */
async function seLeeEncima(page: Page, boton: string) {
  await expect(async () => {
    const aviso = await page.getByText(NO_SE_ENVIO).boundingBox()
    const tocable = await page.getByRole('button', { name: boton }).boundingBox()
    expect((aviso?.y ?? 999) + (aviso?.height ?? 0)).toBeLessThanOrEqual(tocable?.y ?? 0)
    expect((tocable?.y ?? 999) + (tocable?.height ?? 0)).toBeLessThanOrEqual(800)
  }).toPass({ timeout: 5_000 })
}

test('se acaba el envío gratis con el checkout abierto: se avisa, y el segundo toque pide por el total nuevo', async ({
  page,
}) => {
  await envioGratis('2099-12-31')
  await entrar(page, A.email)
  await irAlCheckout(page)
  const confirmar = page.getByRole('button', { name: /Confirmar pedido/ })
  await expect(confirmar).toContainText('45')
  await foto(page, 'total-1-antes-del-toque')

  await envioGratis(null)
  await confirmar.click()
  const aviso = page.getByText('El total cambió a S/ 47.00. Revísalo y vuelve a confirmar.')
  await expect(aviso).toBeVisible()
  await expect(aviso).toBeInViewport()
  await expect(confirmar).toContainText('47')
  expect(await pedidosDe(A.userId)).toEqual([])
  await foto(page, 'total-2-cambio')

  await confirmar.click()
  await page.waitForURL(/\/pedido\//)
  const pedidos = await pedidosDe(A.userId)
  expect(pedidos).toHaveLength(1)
  expect(Number(pedidos[0]?.order_amount) + Number(pedidos[0]?.delivery_fee)).toBe(47)
  expect(Number(pedidos[0]?.client_pays_with)).toBe(47)
  execFileSync('pnpm', ['db:seed:e2e:clean'], { stdio: 'pipe', shell: true })
})

test('el envío gratis se acaba entre la cotización y el pedido: el servidor no lo crea, y se confirma el nuevo', async ({
  page,
}) => {
  await envioGratis('2099-12-31')
  const envios: { clave?: string; total?: string }[] = []
  await page.route('**/api/v1/customer/orders', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    envios.push({
      clave: route.request().headers()['idempotency-key'],
      total: route.request().postDataJSON().expectedTotal,
    })
    if (envios.length === 1) await envioGratis(null)
    await route.continue()
  })
  await entrar(page, A.email)
  await irAlCheckout(page)
  const confirmar = page.getByRole('button', { name: /Confirmar pedido/ })
  await expect(confirmar).toContainText('45')
  await confirmar.click()
  await expect(
    page.getByText('El total cambió a S/ 47.00. Revísalo y vuelve a confirmar.'),
  ).toBeInViewport()
  await expect(confirmar).toContainText('47')
  expect(await pedidosDe(A.userId)).toEqual([])
  expect(envios).toHaveLength(1)

  await confirmar.click()
  await page.waitForURL(/\/pedido\//)
  expect(envios.map((e) => e.total)).toEqual(['45.00', '47.00'])
  expect(new Set(envios.map((e) => e.clave)).size).toBe(1)
  expect(await pedidosDe(A.userId)).toHaveLength(1)
  execFileSync('pnpm', ['db:seed:e2e:clean'], { stdio: 'pipe', shell: true })
})

test('el servidor rechaza renovar la sesión en el checkout: se oculta y pide entrar, y la nota no se guarda', async ({
  page,
}) => {
  await entrar(page, A.email)
  await irAlCheckout(page)
  const nota = page.getByPlaceholder(/Toca el timbre dos veces/)
  await nota.fill('Es el portón azul')

  // La sesión guardada pasa a estar vencida, y la renovación se rechaza una vez.
  const cookies = (await page.context().cookies())
    .filter((c) => c.name.startsWith('tindivo-customer-auth'))
    .sort((a, b) => a.name.localeCompare(b.name))
  const texto = Buffer.from(
    cookies
      .map((c) => c.value)
      .join('')
      .replace('base64-', ''),
    'base64url',
  ).toString()
  const vencida = texto.replace(
    /"expires_at":\d+/,
    `"expires_at":${Math.floor(Date.now() / 1000) - 60}`,
  )
  expect(vencida).not.toBe(texto)
  let resto = `base64-${Buffer.from(vencida).toString('base64url')}`
  await page.context().addCookies(
    cookies.map((c) => {
      const value = resto.slice(0, c.value.length)
      resto = resto.slice(c.value.length)
      return { ...c, value }
    }),
  )
  await page.route(/\/auth\/v1\/token\?grant_type=refresh_token/, (route) =>
    route.fulfill({ status: 400, json: { code: 'refresh_token_not_found', message: 'x' } }),
  )
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

  await expect(nota).toHaveCount(0)
  await expect(page.getByText(E2E.CUSTOMER_ADDRESS)).toHaveCount(0)
  await page.getByRole('button', { name: 'Iniciar sesión' }).click()
  const form = page.locator('form').filter({ hasText: 'Hola de nuevo' })
  await form.getByPlaceholder('tu@correo.com').fill(A.email)
  await form.getByPlaceholder('Tu contraseña').fill(E2E.PASSWORD)
  await form.locator('button[type="submit"]').click()
  await expect(page.getByText(E2E.CUSTOMER_ADDRESS).first()).toBeVisible({ timeout: 20_000 })
  await expect(nota).toHaveValue('')
  expect(await pedidosDe(A.userId)).toEqual([])
})

test('entra otra cuenta con la hoja de direcciones abierta: no cambia ninguna libreta', async ({
  browser,
  page,
}) => {
  await entrar(page, A.email)
  await irAlCheckout(page)
  const antes = await libretas()
  await page
    .getByRole('button', { name: new RegExp(E2E.CUSTOMER_ADDRESS) })
    .first()
    .click()
  await page
    .getByRole('button', { name: /Editar/ })
    .first()
    .click()
  const referencia = page.getByPlaceholder(/Frente a/)
  await referencia.fill('Portón verde, al lado de la bodega')

  await entraLaOtra(browser, page)
  await guardarSiSeDeja(page)
  await expect(page.getByText(NO_SE_ENVIO)).toBeVisible()
  expect(await libretas()).toEqual(antes)
  await seTocaBien(page, 'Cambiar de cuenta')
  await seLeeEncima(page, 'Cambiar de cuenta')
  await foto(page, 'otra-cuenta-direccion')

  await page.getByRole('button', { name: 'Cambiar de cuenta' }).click()
  await page.waitForURL(/\/entrar\?next=%2Fcheckout/)
})

test('entra otra cuenta con el código del celular pedido: no se verifica en la suya', async ({
  browser,
  page,
}) => {
  const verificado = (v: string | null) =>
    db.from('customer_profiles').update({ phone_verified_at: v }).eq('user_id', A.userId)
  const verificaciones: string[] = []
  await page.route('**/customer/phone/send-code', (r) =>
    r.fulfill({ json: { data: { sent: true, channel: 'sms' } } }),
  )
  await page.route('**/customer/phone/verify', (r) => {
    verificaciones.push(r.request().url())
    return r.abort()
  })
  await entrar(page, A.email)
  bien(await verificado(null))
  await page.goto('/cuenta')
  await page.getByRole('button', { name: 'Verificar', exact: true }).first().click()
  await page.getByPlaceholder(/^9/).fill('987654321')
  await page.getByRole('button', { name: 'Enviar código por SMS' }).click()
  const codigo = page.getByPlaceholder(/— —/).last()
  await expect(codigo).toBeVisible()

  await entraLaOtra(browser, page)
  await codigo.fill('123456', { timeout: 1_000 }).catch(() => {})
  await expect(page.getByText(NO_SE_ENVIO)).toBeVisible()
  expect(verificaciones).toEqual([])
  await seTocaBien(page, 'Cambiar de cuenta')
  await seLeeEncima(page, 'Cambiar de cuenta')
  await foto(page, 'otra-cuenta-celular')
  bien(await verificado(new Date().toISOString()))
})

test('entra otra cuenta con Mi cuenta abierta: su nombre no cambia', async ({ browser, page }) => {
  await entrar(page, A.email)
  await page.goto('/cuenta')
  await page.getByRole('button', { name: 'Editar perfil' }).click()
  await page.getByPlaceholder(/nombre/i).fill('Nombre Cambiado')
  await entraLaOtra(browser, page)
  await guardarSiSeDeja(page)
  await expect(page.getByText(NO_SE_ENVIO)).toBeVisible()
  const { data } = await db
    .from('customer_profiles')
    .select('full_name')
    .in('user_id', [A.userId, B.userId])
  expect(data?.map((p) => p.full_name)).not.toContain('Nombre Cambiado')
  const { data: b } = await db.auth.admin.getUserById(B.userId)
  expect(b.user?.user_metadata.full_name).not.toBe('Nombre Cambiado')
  await foto(page, 'otra-cuenta-nombre')
})

test('el nombre propio se guarda y el inicio lo saluda con el nuevo', async ({ page }) => {
  const { data: previo } = await db.auth.admin.getUserById(A.userId)
  await entrar(page, A.email)
  await page.goto('/cuenta')
  await page.getByRole('button', { name: 'Editar perfil' }).click()
  await page.getByPlaceholder(/nombre/i).fill('Rosa Nueva')
  await page.getByRole('button', { name: 'Guardar cambios' }).click()
  await expect
    .poll(
      async () => (await db.auth.admin.getUserById(A.userId)).data.user?.user_metadata.full_name,
    )
    .toBe('Rosa Nueva')
  await page.goto('/')
  await expect(page.getByText(/Rosa/).first()).toBeVisible()
  await db.auth.admin.updateUserById(A.userId, {
    user_metadata: { ...previo.user?.user_metadata, full_name: E2E.CUSTOMERS[0].fullName },
  })
})

/** Confirma, el servidor crea el pedido y su respuesta se pierde. Devuelve las claves que salieron. */
async function confirmarYPerderLaRespuesta(page: Page) {
  const claves: string[] = []
  let perder = true
  await page.route('**/api/v1/customer/orders', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    claves.push(route.request().headers()['idempotency-key'] ?? '')
    if (!perder) return route.continue()
    perder = false
    await route.fetch()
    await route.abort('connectionreset')
  })
  await entrar(page, A.email)
  await irAlCheckout(page)
  await page.getByRole('button', { name: /Confirmar pedido/ }).click()
  const aviso = page.getByText('No sabemos si el pedido entró.')
  await expect(aviso).toBeVisible()
  await expect(aviso).toBeInViewport()
  return claves
}

test.describe('se cortó la señal al confirmar', () => {
  test.beforeEach(() => {
    execFileSync('pnpm', ['db:seed:e2e:clean'], { stdio: 'pipe', shell: true })
  })
  const confirmar = (page: Page) => page.getByRole('button', { name: /Confirmar pedido/ }).click()

  test('recargó y volvió a confirmar: se abre el pedido que sí llegó, no otro', async ({
    page,
  }) => {
    const claves = await confirmarYPerderLaRespuesta(page)
    await foto(page, 'pedido-sin-respuesta')
    await page.reload()
    await confirmar(page)
    await page.waitForURL(/\/pedido\//)
    expect(claves).toHaveLength(1)
    expect(await pedidosDe(A.userId)).toHaveLength(1)
  })

  for (const recarga of [false, true]) {
    test(`con una API sin la ruta de buscar el envío, ${recarga ? 'tras recargar' : 'en la misma pestaña'}: no sale otro y va a sus pedidos`, async ({
      page,
    }) => {
      await page.route('**/customer/orders/attempts/**', (r) =>
        r.fulfill({ status: 404, contentType: 'text/html', body: '<html></html>' }),
      )
      const claves = await confirmarYPerderLaRespuesta(page)
      // Se movió unos metros: el cuerpo del reintento ya no es el mismo.
      await page.context().setGeolocation({ latitude: -9.1511, longitude: -78.2801 })
      if (recarga) await page.reload()
      await confirmar(page)
      await expect(page.getByText('Tu pedido sí se envió.')).toBeVisible()
      await foto(page, 'pedido-si-se-envio')
      await page.getByRole('button', { name: 'Ver mis pedidos' }).click()
      await page.waitForURL(/\/pedidos$/)
      expect(new Set(claves).size).toBe(1)
      const pedidos = await pedidosDe(A.userId)
      expect(pedidos).toHaveLength(1)
      await expect(page.locator(`a[href="/pedido/${pedidos[0]?.short_id}"]`).first()).toBeVisible()
    })
  }

  test('salió de su cuenta y volvió a entrar: confirmar abre el pedido que sí llegó', async ({
    page,
  }) => {
    const claves = await confirmarYPerderLaRespuesta(page)
    await page.goto('/cuenta')
    await page.getByRole('button', { name: /Cerrar sesión$/ }).click()
    await expect
      .poll(async () =>
        (await page.context().cookies()).some((c) => c.name.startsWith('tindivo-customer-auth')),
      )
      .toBe(false)
    await entrar(page, A.email)
    await page.goto('/checkout')
    await confirmar(page)
    await page.waitForURL(/\/pedido\//)
    expect(claves).toHaveLength(1)
    expect(await pedidosDe(A.userId)).toHaveLength(1)
  })

  test('dos bolsas sin respuesta: otro pedido, solo si la persona lo dice; y con uno activo, a verlo', async ({
    page,
  }) => {
    // La primera no llega. La segunda llega y se pierde su respuesta.
    const llegan = [false, true]
    await page.route('**/api/v1/customer/orders', async (route) => {
      if (route.request().method() !== 'POST' || !llegan.length) return route.continue()
      if (llegan.shift()) await route.fetch()
      await route.abort('connectionreset')
    })
    await entrar(page, A.email)
    for (const _vez of [1, 2]) {
      await irAlCheckout(page)
      await confirmar(page)
      await expect(page.getByText('No sabemos si el pedido entró.')).toBeVisible()
    }
    await page.reload()
    await confirmar(page)
    const aviso = page.getByText('Tu pedido anterior sí llegó al restaurante. ¿Quieres hacer otro?')
    await expect(aviso).toBeInViewport()
    for (const boton of ['Ver mis pedidos', 'Ya revisé, hacer este pedido']) {
      await expect(page.getByRole('button', { name: boton })).toBeInViewport({ ratio: 1 })
      await seTocaBien(page, boton)
    }
    await expect(page.getByRole('button', { name: /Confirmar pedido/ })).toHaveCount(0)
    await foto(page, 'pedido-anterior-llego')
    expect(await pedidosDe(A.userId)).toHaveLength(1)

    await page.getByRole('button', { name: 'Ya revisé, hacer este pedido' }).click()
    await expect(
      page.getByText('Ya tienes un pedido activo en este restaurante.', { exact: false }),
    ).toBeInViewport()
    await expect(page.getByRole('button', { name: /Confirmar pedido/ })).toHaveCount(0)
    await foto(page, 'pedido-activo')
    await page.getByRole('button', { name: 'Ver mis pedidos' }).click()
    await page.waitForURL(/\/pedidos$/)
    expect(await pedidosDe(A.userId)).toHaveLength(1)
  })

  test('el pedido que sí llegó ya se canceló: el toque nuevo es otro pedido', async ({ page }) => {
    const claves = await confirmarYPerderLaRespuesta(page)
    bien(
      await db
        .from('orders')
        .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
        .eq('customer_user_id', A.userId),
    )
    await confirmar(page)
    await page.waitForURL(/\/pedido\//)
    expect(new Set(claves).size).toBe(2)
    expect(await pedidosDe(A.userId)).toHaveLength(2)
  })
})
