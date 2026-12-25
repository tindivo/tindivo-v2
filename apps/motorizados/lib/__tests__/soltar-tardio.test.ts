// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-R2-3: un «soltar» que se quedó colgado no puede salir después de que el servidor ya registró que el motorizado sigue
 * con el pedido. Cada «pestaña» es una copia nueva de los módulos sobre el mismo `localStorage` (como `two-tabs.test.ts`).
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

/** Lo que llegó al servidor. */
const llegaron: string[] = []
/** Las acciones que se quedan en el aire, sin llegar, hasta que la prueba decide. */
type Viaje = { llega: (status?: number) => void; cae: () => void }
let retenidas: Record<string, Viaje | null> = {}
let sinRed = false
const respuesta = (status: number) =>
  status < 400
    ? new Response('{"data":{}}')
    : new Response(
        JSON.stringify({ type: 'about:blank', title: 'x', status, code: 'x', detail: 'no' }),
        { status },
      )
vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
  if ((init.method ?? 'GET') === 'GET') {
    const order = { id: 'order-1', shortId: 'ABCD2345', status: 'heading_to_restaurant' }
    return Promise.resolve(new Response(JSON.stringify({ data: { order, isPreview: false } })))
  }
  const { action } = JSON.parse(String(init.body)) as { action: string }
  if (action in retenidas) {
    return new Promise<Response>((resolve, reject) => {
      retenidas[action] = {
        llega: (status = 200) => {
          llegaron.push(action)
          resolve(respuesta(status))
        },
        cae: () => reject(new TypeError('Failed to fetch')),
      }
    })
  }
  if (sinRed) return Promise.reject(new TypeError('Failed to fetch'))
  llegaron.push(action)
  return Promise.resolve(respuesta(200))
})

async function abrirPestana() {
  vi.resetModules()
  const { bindSessionOwner } = await import('../session-scope')
  bindSessionOwner('driver-a')
  const { postTransition, flushQueue } = await import('../transitions')
  const { peekAll } = await import('../offline-queue')
  const { listDiscardedDeliveries } = await import('../discarded-deliveries')
  return {
    toca: (action: string) => postTransition('order-1', action, {}, { shortId: 'ABCD2345' }),
    /** Toca y deja la petición en el aire. */
    async deja(action: string) {
      retenidas[action] = null
      const fin = postTransition('order-1', action, {}, { shortId: 'ABCD2345' })
      fin.catch(() => {})
      await vi.waitFor(() => expect(retenidas[action]).not.toBeNull())
      const viaje = retenidas[action] as Viaje | null
      delete retenidas[action]
      return { fin, llega: (s?: number) => viaje?.llega(s), cae: () => viaje?.cae() }
    },
    vaciar: flushQueue,
    cola: () => peekAll().map((i) => i.action),
    avisos: () => listDiscardedDeliveries().length,
  }
}

beforeEach(() => {
  localStorage.clear()
  llegaron.length = 0
  retenidas = {}
  sinRed = false
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe.each([
  ['en la misma pestaña', false],
  ['desde otra pestaña', true],
])('«soltar» colgado y «Llegué» confirmado %s', (_caso, dos) => {
  async function pestanas() {
    const a = await abrirPestana()
    return { a, b: dos ? await abrirPestana() : a }
  }

  it('directo: el «soltar» falla después; no se guarda, no sale y se dice que falló', async () => {
    const { a, b } = await pestanas()
    const soltar = await a.deja('release')
    expect(await b.toca('arrived')).toBe('ok')
    soltar.cae()
    await expect(soltar.fin).rejects.toThrow('Failed to fetch')
    expect(a.cola()).toEqual([])
    expect(a.avisos()).toBe(0)
    await a.vaciar()
    await b.vaciar()
    expect(llegaron).toEqual(['arrived'])
  })

  it('«Llegué» sale desde la cola con la del «soltar» congelada: al despertar, tampoco sale', async () => {
    const { a, b } = await pestanas()
    const soltar = await a.deja('release')
    sinRed = true
    expect(await b.toca('arrived')).toBe('queued')
    sinRed = false
    // Mientras el «soltar» viaja, lo guardado de ese pedido espera.
    await b.vaciar()
    expect(llegaron).toEqual([])
    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ahora + 46_000)
    await b.vaciar()
    expect(llegaron).toEqual(['arrived'])
    soltar.cae()
    await expect(soltar.fin).rejects.toThrow()
    await a.vaciar()
    expect(llegaron).toEqual(['arrived'])
  })

  it('el «soltar» se guarda mientras «Llegué» viaja: espera, y al confirmarse se retira con su aviso', async () => {
    const { a, b } = await pestanas()
    const soltar = await a.deja('release')
    const llegue = await b.deja('arrived')
    soltar.cae()
    expect(await soltar.fin).toBe('queued')
    expect(a.avisos()).toBe(1)
    await a.vaciar()
    expect(llegaron).toEqual([])

    llegue.llega()
    expect(await llegue.fin).toBe('ok')
    expect(a.cola()).toEqual([])
    expect(a.avisos()).toBe(0)
    await a.vaciar()
    expect(llegaron).toEqual(['arrived'])
  })

  it('el servidor niega «Llegué»: el «soltar» sigue en pie y sale (control)', async () => {
    const { a, b } = await pestanas()
    const soltar = await a.deja('release')
    const llegue = await b.deja('arrived')
    soltar.cae()
    await soltar.fin
    llegue.llega(409)
    await expect(llegue.fin).rejects.toThrow()
    await a.vaciar()
    expect(llegaron).toEqual(['arrived', 'release'])
  })

  it('el reloj del teléfono se atrasa entre los dos toques: manda lo que se tocó después', async () => {
    const { a, b } = await pestanas()
    const soltar = await a.deja('release')
    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ahora - 5 * 60_000)
    expect(await b.toca('arrived')).toBe('ok')
    soltar.cae()
    await expect(soltar.fin).rejects.toThrow()
    await a.vaciar()
    expect(llegaron).toEqual(['arrived'])
  })
})

it('se tocó «Llegué» y DESPUÉS «soltar»: el «soltar» sale (control)', async () => {
  const a = await abrirPestana()
  await a.toca('arrived')
  sinRed = true
  await a.toca('release')
  sinRed = false
  await a.vaciar()
  expect(llegaron).toEqual(['arrived', 'release'])
})

it('la pestaña murió con «Llegué» en el aire: el «soltar» espera como mucho 45 s', async () => {
  const a = await abrirPestana()
  const soltar = await a.deja('release')
  await a.deja('arrived')
  soltar.cae()
  await soltar.fin
  const b = await abrirPestana()
  await b.vaciar()
  expect(llegaron).toEqual([])
  const ahora = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => ahora + 46_000)
  await b.vaciar()
  expect(llegaron).toEqual(['release'])
})

it('recojo colgado y entrega ya guardada: la entrega no sale antes que su recojo', async () => {
  const a = await abrirPestana()
  const recojo = await a.deja('pickup')
  sinRed = true
  expect(await a.toca('deliver')).toBe('queued')
  sinRed = false
  await a.vaciar()
  expect(llegaron).toEqual([])
  recojo.cae()
  expect(await recojo.fin).toBe('queued')
  await a.vaciar()
  expect(llegaron).toEqual(['pickup', 'deliver'])
})

it.each([
  ['ya guardado', false],
  ['aún colgado', true],
])('«Llegué» %s, suelta el pedido y lo vuelve a tomar: el de antes no sale', async (_caso, colgado) => {
  const a = await abrirPestana()
  const llegue = await a.deja('arrived')
  if (!colgado) {
    llegue.cae()
    await llegue.fin
  }
  expect(await a.toca('release')).toBe('ok')
  expect(await a.toca('take')).toBe('ok')
  if (colgado) {
    llegue.cae()
    await expect(llegue.fin).rejects.toThrow()
  }
  await a.vaciar()
  expect(llegaron).toEqual(['release', 'take'])
  expect(a.cola()).toEqual([])
})

it('una entrega guardada nunca se retira por lo que se hizo después', async () => {
  const a = await abrirPestana()
  sinRed = true
  await a.toca('deliver')
  sinRed = false
  await a.toca('release')
  expect(a.cola()).toEqual(['deliver'])
  await a.vaciar()
  expect(llegaron).toEqual(['release', 'deliver'])
})
