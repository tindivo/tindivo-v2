// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-R2-4: qué pasa con lo guardado sin señal si se vuelve a la web anterior y después otra vez a esta. La anterior se
 * reproduce con las operaciones de `offline-queue.ts` en `66658c34`, que leían y escribían la lista entera.
 */

vi.mock('../supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'driver-a' }, access_token: 'tok-a' } },
      }),
    },
  }),
}))

/** El pedido en el servidor. */
let pagado: string | null = null
let sinRed = false
let envios = 0
vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
  if (sinRed) throw new TypeError('Failed to fetch')
  if ((init.method ?? 'GET') === 'GET') {
    const order = {
      id: 'order-1',
      shortId: 'ABCD2345',
      status: pagado ? 'delivered' : 'picked_up',
      paymentReal: pagado,
    }
    return new Response(JSON.stringify({ data: { order, isPreview: false } }))
  }
  envios++
  if (pagado) {
    const problema = {
      type: 'about:blank',
      title: 'x',
      status: 409,
      code: 'conflict',
      detail: 'no',
    }
    return new Response(JSON.stringify(problema), { status: 409 })
  }
  pagado = (JSON.parse(String(init.body)) as { paymentReal: string }).paymentReal
  return new Response('{"data":{}}')
})

async function versionNueva() {
  vi.resetModules()
  const { bindSessionOwner } = await import('../session-scope')
  bindSessionOwner('driver-a')
  return {
    ...(await import('../transitions')),
    ...(await import('../offline-queue')),
    ...(await import('../discarded-deliveries')),
  }
}

const V1 = 'tindivo.drv.outbox.v1'
const versionAnterior = {
  peekAll: () => JSON.parse(localStorage.getItem(V1) ?? '[]') as { key: string }[],
  /** Lo que hacía en cada envío: reescribir la lista entera. */
  usar() {
    localStorage.setItem(V1, JSON.stringify([...this.peekAll(), { key: 'vieja' }]))
    localStorage.setItem(V1, JSON.stringify(this.peekAll().filter((i) => i.key !== 'vieja')))
  },
}

async function entregarSinSenal() {
  sinRed = true
  const app = await versionNueva()
  expect(await app.postTransition('order-1', 'deliver', { paymentReal: 'paid_cash' })).toBe(
    'queued',
  )
  sinRed = false
}

beforeEach(() => {
  localStorage.clear()
  pagado = null
  sinRed = false
  envios = 0
})

describe('entrega guardada → web anterior → web nueva', () => {
  it('la anterior no la ve ni la borra, y el pedido sigue abierto en el servidor; al volver, sale', async () => {
    await entregarSinSenal()
    expect(versionAnterior.peekAll()).toEqual([])
    versionAnterior.usar()
    expect(pagado).toBeNull()

    const app = await versionNueva()
    await app.flushQueue()
    expect(pagado).toBe('paid_cash')
    expect(app.peekAll()).toEqual([])
    expect(app.listDiscardedDeliveries()).toEqual([])
  })

  it.each([
    ['con el mismo pago: se da por hecha, sin avisos', 'paid_cash', []],
    [
      'con otro pago: se le avisa',
      'paid_yape',
      ['ya figura entregado con otra forma de pago. Avísale al restaurante.'],
    ],
  ])('la volvió a entregar en la anterior %s, y no se registra dos veces', async (_caso, pago, avisos) => {
    await entregarSinSenal()
    pagado = pago
    const app = await versionNueva()
    await app.flushQueue()
    expect(envios).toBe(1)
    expect(pagado).toBe(pago)
    expect(app.peekAll()).toEqual([])
    expect(app.listDiscardedDeliveries().map((d) => d.detail)).toEqual(avisos)
  })
})
