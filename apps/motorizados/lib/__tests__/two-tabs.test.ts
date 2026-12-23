// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * CAX-D-005: dos pestañas del mismo navegador comparten la cola y los avisos. Ninguna puede borrar lo que guardó la
 * otra, ni enviar lo mismo a la vez, ni quedarse sin enviar porque la otra esté congelada.
 *
 * Cada «pestaña» es una copia nueva de los módulos (su propia memoria) sobre el mismo `localStorage` y los mismos Web
 * Locks. Para intercalarlas a mitad de una operación síncrona, `alSiguienteLectura` cuela a la otra justo después de
 * que la primera lea y antes de que escriba, que es lo que hacen dos procesos de verdad.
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

const envios: string[] = []
let alEnviar: (path: string) => Promise<Response> = async () => new Response('{"data":{}}')
vi.stubGlobal('fetch', (url: string) => {
  const path = new URL(url).pathname.replace('/api/v1', '')
  envios.push(path)
  return alEnviar(path)
})

async function abrirPestana() {
  vi.resetModules()
  const { bindSessionOwner } = await import('../session-scope')
  bindSessionOwner('driver-a')
  return {
    ...(await import('../offline-queue')),
    ...(await import('../transitions')),
    ...(await import('../discarded-deliveries')),
  }
}

const entrega = (n: number, ts = n) => ({
  key: `k${n}`,
  orderId: `order-${n}`,
  action: 'deliver',
  params: { paymentReal: 'paid_cash' },
  ts,
  shortId: `ABCD234${n}`,
  ownerId: 'driver-a',
})
const aviso = (n: number) => ({
  key: `k${n}`,
  orderId: `order-${n}`,
  shortId: `ABCD234${n}`,
  detail: 'no',
  at: n,
  ownerId: 'driver-a',
})
const claves = (lista: { key: string }[]) => lista.map((i) => i.key).sort()

const leer = Storage.prototype.getItem
function alSiguienteLectura(hacer: () => void) {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
    const valor = leer.call(this, k)
    vi.mocked(Storage.prototype.getItem).mockRestore()
    hacer()
    return valor
  })
}

const conWebLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
function sinWebLocks() {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
}

beforeEach(() => {
  localStorage.clear()
  envios.length = 0
  alEnviar = async () => new Response('{"data":{}}')
})
afterEach(() => {
  vi.restoreAllMocks()
  if (conWebLocks) Object.defineProperty(navigator, 'locks', conWebLocks)
})

describe('ninguna pestaña borra lo que guardó la otra', () => {
  it('las dos encolan a la vez: quedan las dos entregas', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    alSiguienteLectura(() => expect(b.enqueue(entrega(2))).toBe(true))
    expect(a.enqueue(entrega(1))).toBe(true)
    expect(claves(a.peekAll())).toEqual(['k1', 'k2'])
    // Las dos se ven hechas en el tablero de cualquiera de las dos.
    expect(a.getOptimistic()).toEqual({ 'order-1': 'delivered', 'order-2': 'delivered' })
  })

  it('una encola mientras la otra retira lo que acaba de enviar: lo nuevo no se pierde', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    a.enqueue(entrega(1))
    alEnviar = async () => {
      alSiguienteLectura(() => b.enqueue(entrega(2)))
      return new Response('{"data":{}}')
    }
    await a.flushQueue()
    expect(claves(a.peekAll())).toEqual(['k2'])
  })

  it('las dos apuntan un aviso a la vez: quedan los dos', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    alSiguienteLectura(() => b.recordDiscardedDelivery(aviso(2)))
    a.recordDiscardedDelivery(aviso(1))
    const c = await abrirPestana()
    expect(claves(c.listDiscardedDeliveries())).toEqual(['k1', 'k2'])
  })

  it('una cierra un aviso mientras la otra apunta otro: el nuevo no se pierde', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    a.recordDiscardedDelivery(aviso(1))
    alSiguienteLectura(() => b.recordDiscardedDelivery(aviso(2)))
    a.dismissDiscardedDelivery('k1')
    const c = await abrirPestana()
    expect(claves(c.listDiscardedDeliveries())).toEqual(['k2'])
  })

  it('un aviso guardado que se cierra en otra pestaña no vuelve como «sin guardar» en esta', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    a.recordDiscardedDelivery(aviso(1))
    b.dismissDiscardedDelivery('k1')
    expect(a.listDiscardedDeliveries()).toEqual([])
  })
})

describe.each([
  // Que no pase por la otra rama sin que nadie lo note (haría falta Node 24.5).
  ['con Web Locks', () => expect(navigator.locks).toBeDefined()],
  ['sin Web Locks', sinWebLocks],
])('solo una pestaña envía a la vez, %s', (_caso, preparar) => {
  beforeEach(preparar)

  it('las dos vacían la cola a la vez: cada entrega sale una sola vez', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    a.enqueue(entrega(1))
    a.enqueue(entrega(2))
    await Promise.all([a.flushQueue(), b.flushQueue()])
    expect(envios).toEqual([
      '/driver/orders/order-1/transition',
      '/driver/orders/order-2/transition',
    ])
    expect(a.peekAll()).toEqual([])

    // El turno se suelta: lo siguiente sale desde cualquiera.
    b.enqueue(entrega(3))
    await b.flushQueue()
    expect(envios).toHaveLength(3)
  })

  it('la que tenía el turno se congeló: la otra espera, y pasado el plazo envía ella; la congelada no sigue', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    a.enqueue(entrega(1))
    a.enqueue(entrega(2))
    const enVuelo: ((r: Response) => void)[] = []
    alEnviar = () => new Promise((r) => enVuelo.push(r))
    const contestar = (n: number) => enVuelo[n]?.(new Response('{"data":{}}'))
    const congelada = a.flushQueue()
    await vi.waitFor(() => expect(envios).toHaveLength(1))

    await b.flushQueue()
    expect(envios).toHaveLength(1)

    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ahora + 60_000)
    const relevo = b.flushQueue()
    await vi.waitFor(() => expect(envios).toHaveLength(2))

    // Despierta con la entrega 2 aún por salir y el turno ya en manos de la otra: no la envía ella.
    contestar(0)
    await congelada
    await new Promise((r) => setTimeout(r, 10))
    expect(envios).toHaveLength(2)

    contestar(1)
    await vi.waitFor(() => expect(envios).toHaveLength(3))
    contestar(2)
    await relevo
    expect(envios.map((p) => p.split('/')[3])).toEqual(['order-1', 'order-1', 'order-2'])
    expect(b.peekAll()).toEqual([])
  })
})

describe('lo guardado con el formato anterior no se pierde', () => {
  const V1 = 'tindivo.drv.outbox.v1'
  const AVISOS_V1 = 'tindivo.drv.discarded-deliveries.v1'

  it('sale en su orden aunque el reloj se atrasara, y antes que lo nuevo', async () => {
    localStorage.setItem(V1, JSON.stringify([entrega(1, 5_000), entrega(2, 1_000)]))
    const a = await abrirPestana()
    a.enqueue(entrega(3, a.takePlace()))
    expect(a.peekAll().map((i) => i.key)).toEqual(['k1', 'k2', 'k3'])
    expect(a.queueSize()).toBe(3)
    await a.flushQueue()
    expect(envios.map((p) => p.split('/')[3])).toEqual(['order-1', 'order-2', 'order-3'])
    expect(a.peekAll()).toEqual([])
  })

  it('un fallo pasajero le cuenta el intento sin duplicarlo ni moverlo', async () => {
    localStorage.setItem(V1, JSON.stringify([entrega(1), entrega(2)]))
    const a = await abrirPestana()
    alEnviar = async (path) =>
      path.includes('order-1')
        ? new Response('caído', { status: 503 })
        : new Response('{"data":{}}')
    await a.flushQueue()
    expect(a.peekAll()).toEqual([{ ...entrega(1), fails: 1 }])
  })

  it('una pestaña con la versión anterior guarda algo mientras esta retira lo suyo: no se pierde', async () => {
    localStorage.setItem(V1, JSON.stringify([entrega(1)]))
    const a = await abrirPestana()
    // La versión anterior lee la lista entera, añade y la reescribe, justo después de que esta la lea para retirar.
    let retirando = false
    const quitar = Storage.prototype.removeItem
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      const valor = leer.call(this, k)
      if (retirando && k === V1) {
        retirando = false
        localStorage.setItem(V1, JSON.stringify([...JSON.parse(valor ?? '[]'), entrega(2)]))
      }
      return valor
    })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
      this: Storage,
      k: string,
    ) {
      if (k.endsWith(':k1')) retirando = true
      quitar.call(this, k)
    })
    a.remove('k1')
    vi.restoreAllMocks()
    if (retirando) localStorage.setItem(V1, JSON.stringify([entrega(1), entrega(2)]))

    expect(claves(a.peekAll())).toEqual(['k2'])
    // Lo retirado sigue retirado en otra pestaña y al recargar.
    const c = await abrirPestana()
    expect(claves(c.peekAll())).toEqual(['k2'])
    await c.flushQueue()
    expect(envios).toEqual(['/driver/orders/order-2/transition'])
  })

  it('con el teléfono lleno, la marca de lo retirado entra en el sitio que se libera', async () => {
    localStorage.setItem(V1, JSON.stringify([entrega(1)]))
    const a = await abrirPestana()
    a.updateQueued('k1', { fails: 1 })
    const llena = localStorage.length
    const guardar = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) {
      if (localStorage.length >= llena) throw new DOMException('lleno', 'QuotaExceededError')
      guardar.call(this, k, v)
    })
    a.remove('k1')
    vi.restoreAllMocks()
    const trasRecargar = await abrirPestana()
    expect(trasRecargar.peekAll()).toEqual([])
  })

  it('los avisos anteriores se siguen viendo y se pueden cerrar', async () => {
    localStorage.setItem(AVISOS_V1, JSON.stringify([aviso(1), aviso(2)]))
    const a = await abrirPestana()
    a.dismissDiscardedDelivery('k1')
    expect(a.listDiscardedDeliveries()).toEqual([{ ...aviso(2), persisted: true }])
  })
})

describe('un aviso que no se pudo guardar', () => {
  it('manda sobre el «sigue sin confirmarse» guardado antes: el rechazo no se pierde', async () => {
    const a = await abrirPestana()
    a.recordDiscardedDelivery({ ...aviso(1), pending: true })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('lleno', 'QuotaExceededError')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    a.recordDiscardedDelivery(aviso(1))
    expect(a.listDiscardedDeliveries()).toEqual([{ ...aviso(1), persisted: false }])
  })
})
