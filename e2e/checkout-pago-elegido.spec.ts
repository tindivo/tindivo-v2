import { execFileSync } from 'node:child_process'
import { expect, type Page, test } from '@playwright/test'
import { E2E } from '../apps/api/scripts/e2e-fixtures.ts'

/**
 * El pago elegido sobrevive a salir del checkout y volver (2026-12-26).
 *
 * El cliente marcaba «Yape o Plin», volvía a la carta por algo más y al regresar el checkout estaba en «Efectivo»: el
 * pedido salía con un pago que no eligió. El POST se intercepta, así que esta prueba no crea pedidos.
 */
test.use({
  viewport: { width: 390, height: 844 },
  geolocation: { latitude: -9.151, longitude: -78.28 },
  permissions: ['geolocation'],
})

test.beforeAll(() => {
  execFileSync('pnpm', ['db:seed:e2e'], { stdio: 'pipe', shell: true })
})

async function irAPagar(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Ver mi bolsa/ }).click()
  await page.getByRole('button', { name: 'Ir a pagar' }).last().click()
  await page.waitForURL(/checkout/)
  await expect(page.getByText('¿Cómo pagas?')).toBeVisible()
}

test('Yape y el billete elegidos siguen ahí al volver, y eso es lo que se envía', async ({
  page,
}) => {
  const enviados: { paymentIntent: string; cashPayingWith?: number }[] = []
  await page.route('**/api/v1/customer/orders', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    enviados.push(route.request().postDataJSON())
    await route.abort()
  })
  const confirmar = async () => {
    const antes = enviados.length
    await page.getByRole('button', { name: /Confirmar pedido/ }).click()
    await expect.poll(() => enviados.length, { timeout: 20_000 }).toBe(antes + 1)
    return enviados[antes]
  }

  let cargasDeDirecciones = 0
  page.on('request', (r) => {
    if (r.url().includes('/rest/v1/customer_addresses')) cargasDeDirecciones += 1
  })

  await page.goto('/entrar')
  await page.getByRole('button', { name: 'Iniciar sesión' }).click()
  const form = page.locator('form').filter({ hasText: 'Hola de nuevo' })
  await form.getByPlaceholder('tu@correo.com').fill(E2E.CUSTOMER_EMAIL)
  await form.getByPlaceholder('Tu contraseña').fill(E2E.PASSWORD)
  await form.locator('button[type="submit"]').click()
  await page.waitForURL((url) => !url.pathname.startsWith('/entrar'), { timeout: 20_000 })
  await expect
    .poll(async () =>
      (await page.context().cookies()).some((c) => c.name === 'tindivo-customer-auth'),
    )
    .toBe(true)

  await page.goto(`/negocio/${E2E.BUSINESS_ID}`)
  await page.getByText(E2E.ITEM_POLLO_NAME).first().click()
  await page.getByRole('button', { name: /^Agregar ·/ }).click()
  await irAPagar(page)

  // Yape al recibir: salir a la carta, volver y recargar.
  const yape = page.getByRole('radio', { name: /Yape o Plin\s*, al recibir/ })
  await page.waitForLoadState('networkidle')
  const cargasAntes = cargasDeDirecciones
  await page.locator('label').filter({ has: yape }).click()
  await expect(yape).toBeChecked()
  // Tocar el pago no vuelve a cargar la cuenta: esa carga repone la dirección predeterminada sobre la elegida.
  await page.waitForTimeout(1_000)
  expect(cargasDeDirecciones).toBe(cargasAntes)
  await page.getByRole('button', { name: 'Volver' }).click()
  await page.waitForURL(/negocio/)
  await irAPagar(page)
  await expect(yape).toBeChecked()
  await page.reload()
  await expect(yape).toBeChecked()
  expect(await confirmar()).toMatchObject({ paymentIntent: 'pending_yape' })

  // Efectivo con un billete de S/50: el vuelto también sobrevive.
  const efectivo = page.getByRole('radio', { name: /Efectivo\s*, al recibir/ })
  await page.locator('label').filter({ has: efectivo }).click()
  await page.getByRole('button', { name: /^S\/ 50/ }).click()
  await page.getByRole('button', { name: 'Volver' }).click()
  await page.waitForURL(/negocio/)
  await irAPagar(page)
  await expect(page.getByText(/El motorizado sale con tu vuelto/)).toBeVisible()
  expect(await confirmar()).toMatchObject({ paymentIntent: 'pending_cash', cashPayingWith: 50 })

  // Mientras se envía no se puede marcar otro pago: se veía Yape y salía el efectivo que ya iba en camino.
  let soltar = () => {}
  const espera = new Promise<void>((r) => {
    soltar = r
  })
  await page.route('**/rpc/effective_max_change', async (route) => {
    await espera
    await route.continue()
  })
  const enviado = confirmar()
  await expect(yape).toBeDisabled()
  await expect(efectivo).toBeChecked()
  soltar()
  expect(await enviado).toMatchObject({ paymentIntent: 'pending_cash', cashPayingWith: 50 })
  await expect(yape).toBeEnabled()

  // Salir antes de que se envíe lo deja sin enviar: al volver podía marcarse Yape y salir el efectivo de antes.
  let soltarOtra = () => {}
  const otraEspera = new Promise<void>((r) => {
    soltarOtra = r
  })
  await page.unroute('**/rpc/effective_max_change')
  await page.route('**/rpc/effective_max_change', async (route) => {
    await otraEspera
    await route.continue()
  })
  let salieron = 0
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/customer/orders')) salieron += 1
  })
  await page.getByRole('button', { name: /Confirmar pedido/ }).click()
  await expect(yape).toBeDisabled()
  await page.getByRole('button', { name: 'Volver' }).click()
  await page.waitForURL(/negocio/)
  soltarOtra()
  await page.waitForTimeout(3_000)
  expect(salieron).toBe(0)
})
