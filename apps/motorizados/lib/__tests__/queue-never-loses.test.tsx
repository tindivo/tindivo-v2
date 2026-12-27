// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Lo que cierra un pedido (entregar, «no apareció») nunca se pierde ni se niega en falso:
 *
 * - si el teléfono no puede guardar la acción sin señal, no se dice «entregado»;
 * - si el servidor ya la había registrado y se perdió la respuesta, no se dice «no se registró»;
 * - un fallo pasajero del servidor nunca la saca de la cola; si dura, se avisa de que sigue sin confirmarse;
 * - un «no apareció» rechazado avisa igual que una entrega.
 *
 * Corre el `api.ts` real y se mira cada `fetch`.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
vi.mock('../supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: sesionActual } }) },
  }),
}))

const envios: { path: string; key: string | null }[] = []
const acciones: string[] = []
let alLeer: () => Promise<Response> = async () => new Response('{}', { status: 500 })
let alEnviar: (path: string) => Promise<Response> = async () => new Response('{"data":{}}')
vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
  const path = new URL(url).pathname.replace('/api/v1', '')
  if ((init.method ?? 'GET') === 'GET') return alLeer()
  envios.push({ path, key: new Headers(init.headers).get('idempotency-key') })
  acciones.push(JSON.parse(String(init.body)).action)
  return alEnviar(path)
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('../session-scope')
const { flushQueue, postTransition } = await import('../transitions')
const { enqueue, getOptimistic, peekAll } = await import('../offline-queue')
const {
  dismissDiscardedDelivery,
  listDiscardedDeliveries,
  resetDiscardedDeliveriesMemoryForTests,
} = await import('../discarded-deliveries')
const { DiscardedDeliveriesNotice } = await import('@/components/discarded-deliveries-notice')

const sinRed = () => Promise.reject(new TypeError('Failed to fetch'))
const problema = (status: number, detail: string) =>
  new Response(JSON.stringify({ type: 'about:blank', title: 'x', status, code: 'x', detail }), {
    status,
  })
const detalle = (
  status: string,
  paymentReal: string | null = null,
  extra: Record<string, unknown> = {},
) =>
  new Response(
    JSON.stringify({
      data: {
        order: {
          id: 'order-1',
          shortId: 'ABCD2345',
          status,
          arrivedAtCustomerAt: null,
          paymentReal,
          ...extra,
        },
        isPreview: false,
      },
    }),
  )

function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(null)
  bindSessionOwner(id)
}

async function encolar(action: string, params: Record<string, unknown> = {}, order = 'order-1') {
  alEnviar = sinRed
  expect(await postTransition(order, action, params, { shortId: 'ABCD2345' })).toBe('queued')
  envios.length = 0
}

beforeEach(() => {
  localStorage.clear()
  envios.length = 0
  resetSessionScopeForTests()
  resetDiscardedDeliveriesMemoryForTests()
  entra('driver-a')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetSessionScopeForTests()
})

describe('«soltar» caduca; lo que ya pasó, no', () => {
  const alCabo = (ms: number) => {
    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ahora + ms)
  }
  const MIN = 60_000
  const NO_SE_SOLTO =
    'No se soltó el pedido #ABCD2345: sigue a tu cargo. Suéltalo otra vez si aún quieres.'
  function aviso() {
    render(<DiscardedDeliveriesNotice />)
    return screen.getByRole('alert').querySelector('p')?.textContent
  }

  it.each([
    ['un corte de red', sinRed],
    [
      'un 503 con otra cuenta ya dentro',
      async () => {
        entra('driver-b')
        return problema(503, 'caído')
      },
    ],
  ])('se guardó por %s y se reintenta al día siguiente: no suelta el pedido y se lo dice', async (_caso, falla) => {
    alEnviar = falla
    await postTransition('order-1', 'release', { reason: 'averia' }, { shortId: 'ABCD2345' })
    entra('driver-a')
    expect(peekAll()).toHaveLength(1)
    envios.length = 0
    alCabo(24 * 60 * MIN)
    alEnviar = async () => new Response('{"data":{}}')
    alLeer = async () => detalle('heading_to_restaurant')
    await flushQueue()
    expect(envios).toEqual([])
    expect(peekAll()).toEqual([])
    expect(aviso()).toBe(NO_SE_SOLTO)
    screen.getByRole('button', { name: /Cerrar aviso/ }).click()
    expect(listDiscardedDeliveries()).toEqual([])
  })

  const vistaPrevia = () =>
    new Response(JSON.stringify({ data: { order: { status: 'waiting_driver' }, isPreview: true } }))
  const ajeno = () => problema(404, 'Pedido no encontrado')
  const yaNoEsSuyo: [string, () => Response][] = [
    ['ya lo soltó y nadie lo tomó', vistaPrevia],
    ['lo lleva otro', ajeno],
    ['lo recogió desde otro teléfono', () => detalle('picked_up')],
    ['se entregó', () => detalle('delivered', 'paid_cash')],
    ['se canceló', () => detalle('cancelled')],
  ]
  it.each(
    yaNoEsSuyo,
  )('caducó y %s: se retira sin afirmar que sigue a su cargo', async (_caso, leer) => {
    await encolar('release', { reason: 'averia' })
    alCabo(24 * 60 * MIN)
    alLeer = async () => leer()
    await flushQueue()
    expect(envios).toEqual([])
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it.each([
    ['no hay red', sinRed],
    ['el servidor falla', async () => problema(503, 'caído')],
  ])('caducó y %s al preguntar: espera, sin enviarlo ni afirmar nada', async (_caso, leer) => {
    await encolar('release', { reason: 'averia' })
    alCabo(24 * 60 * MIN)
    alLeer = leer
    await flushQueue()
    expect(envios).toEqual([])
    expect(peekAll()).toHaveLength(1)
    expect(aviso()).toContain('pendiente de enviar')
  })

  it('el servidor lo niega y sigue a su cargo: se lo dice', async () => {
    await encolar('release', { reason: 'averia' })
    alEnviar = async () => problema(409, 'El pedido no está en un estado que permita soltarlo')
    alLeer = async () => detalle('waiting_at_restaurant')
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(aviso()).toBe(NO_SE_SOLTO)
  })

  it.each(
    yaNoEsSuyo,
  )('el servidor lo niega y %s: no afirma que sigue a su cargo', async (_caso, leer) => {
    await encolar('release', { reason: 'averia' })
    alEnviar = async () => problema(409, 'no')
    alLeer = async () => leer()
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('al soltar sin señal dice que quedó pendiente, y el aviso se va cuando sale', async () => {
    await encolar('release', { reason: 'averia' })
    expect(aviso()).toBe(
      'Soltar el pedido #ABCD2345 quedó pendiente de enviar. Hasta que se confirme, cuenta con que sigue a tu cargo.',
    )
    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('lo suelta otra vez y sale: el «no se soltó» de antes ya no es cierto y se va', async () => {
    await encolar('release', { reason: 'averia' })
    alEnviar = async () => problema(409, 'no')
    alLeer = async () => detalle('waiting_at_restaurant')
    await flushQueue()
    expect(listDiscardedDeliveries()).toHaveLength(1)
    alEnviar = async () => new Response('{"data":{}}')
    await postTransition('order-1', 'release', { reason: 'averia' }, { shortId: 'ABCD2345' })
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('con algo de otra cuenta guardado con el reloj adelantado, un «soltar» recién tocado sale', async () => {
    enqueue({
      key: 'de-b',
      orderId: 'order-b',
      action: 'pickup',
      params: {},
      ts: Date.now() + 24 * 60 * MIN,
      ownerId: 'driver-b',
    })
    await encolar('release', { reason: 'averia' })
    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(envios.map((e) => e.path)).toEqual(['/driver/orders/order-1/transition'])
  })

  it('guardado sin la hora en que se tocó (versión anterior): no se envía, se avisa', async () => {
    enqueue({
      key: 'sin-hora',
      orderId: 'order-1',
      action: 'release',
      params: { reason: 'averia' },
      ts: Date.now(),
      shortId: 'ABCD2345',
      ownerId: 'driver-a',
    })
    alLeer = async () => detalle('heading_to_restaurant')
    await flushQueue()
    expect(envios).toEqual([])
    expect(aviso()).toBe(NO_SE_SOLTO)
  })

  it('después sale directa otra acción de ese pedido: el «soltar» guardado ya no vale', async () => {
    await encolar('release', { reason: 'averia' })
    await encolar('release', { reason: 'averia' }, 'order-2')
    alEnviar = async () => new Response('{"data":{}}')
    expect(await postTransition('order-1', 'arrived')).toBe('ok')
    expect(peekAll().map((i) => i.orderId)).toEqual(['order-2'])
    expect(listDiscardedDeliveries().map((d) => d.orderId)).toEqual(['order-2'])
  })

  /** Toca `primera`, que se queda colgada; toca `segunda`, que falla al momento; y luego falla la primera. */
  async function seGuardanAlReves(primera: string, segunda: string, salto = 5_000) {
    const inicio = Date.now()
    let caer: () => void = () => {}
    alEnviar = () =>
      new Promise((_, rej) => {
        caer = () => rej(new TypeError('Failed to fetch'))
      })
    const colgada = postTransition(
      'order-1',
      primera,
      { reason: 'averia' },
      { shortId: 'ABCD2345' },
    )
    await vi.waitFor(() => expect(envios).toHaveLength(1))
    const reloj = vi.spyOn(Date, 'now').mockImplementation(() => inicio + salto)
    await encolar(segunda, { reason: 'averia' })
    caer()
    expect(await colgada).toBe('queued')
    reloj.mockRestore()
    envios.length = 0
    acciones.length = 0
    alEnviar = async () => new Response('{"data":{}}')
  }

  it('«Llegué» se tocó antes pero se guardó después: salen los dos, en el orden en que se tocaron', async () => {
    await seGuardanAlReves('arrived', 'release')
    expect(aviso()).toContain('pendiente de enviar')
    await flushQueue()
    expect(acciones).toEqual(['arrived', 'release'])
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('«soltar» se tocó antes pero se guardó después: siguió con el pedido, solo sale «Llegué»', async () => {
    // La del «soltar» se congeló: «Llegué» ya no la espera (`releaseSettled`).
    await seGuardanAlReves('release', 'arrived', 46_000)
    await flushQueue()
    expect(acciones).toEqual(['arrived'])
    expect(peekAll()).toEqual([])
  })

  /** Sin señal: toca `antes`, el reloj del teléfono se atrasa `ms` y toca `luego`. Devuelve lo que sale al volver. */
  async function conElRelojAtrasado(antes: string[], ms: number, luego: string) {
    for (const accion of antes) await encolar(accion, { reason: 'averia' })
    alCabo(-ms)
    await encolar(luego)
    acciones.length = 0
    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(peekAll()).toEqual([])
    return acciones
  }

  it('soltar, llegar y recoger; el reloj se atrasa una hora; entrega y cobra: la entrega sale la última', async () => {
    expect(await conElRelojAtrasado(['release', 'arrived', 'pickup'], 60 * MIN, 'deliver')).toEqual(
      ['arrived', 'pickup', 'deliver'],
    )
  })

  it('llegar; el reloj se atrasa cinco minutos; soltar: el «soltar» sigue en pie', async () => {
    expect(await conElRelojAtrasado(['arrived'], 5 * MIN, 'release')).toEqual([
      'arrived',
      'release',
    ])
  })

  it('con un «soltar» en la cola y el recojo aún en vuelo, el reloj se atrasa y entrega: el recojo va antes', async () => {
    await encolar('release', { reason: 'averia' })
    await seGuardanAlReves('pickup', 'deliver', -60 * MIN)
    await flushQueue()
    expect(acciones).toEqual(['pickup', 'deliver'])
  })

  it('tras un «no se soltó», la cola envía bien otra acción de ese pedido: el aviso se va', async () => {
    await encolar('release', { reason: 'averia' })
    alEnviar = async () => problema(409, 'no')
    alLeer = async () => detalle('heading_to_restaurant')
    await flushQueue()
    expect(listDiscardedDeliveries()).toHaveLength(1)
    await encolar('arrived')
    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('la acción directa se tocó ANTES del «soltar» y responde después: el «soltar» sigue en pie (control)', async () => {
    let responder: (r: Response) => void = () => {}
    alEnviar = () =>
      new Promise((r) => {
        responder = r
      })
    const llegada = postTransition('order-1', 'arrived')
    await vi.waitFor(() => expect(envios).toHaveLength(1))
    await encolar('release', { reason: 'averia' })
    responder(new Response('{"data":{}}'))
    expect(await llegada).toBe('ok')
    expect(peekAll().map((i) => i.action)).toEqual(['release'])
  })

  it('siguió con el pedido después de soltarlo sin señal: sale lo que hizo, no el «soltar»', async () => {
    await encolar('release', { reason: 'averia' })
    await encolar('pickup')
    await encolar('deliver', { paymentReal: 'paid_cash' })
    const guardadas = peekAll().map((i) => i.key)
    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(envios.map((e) => e.key)).toEqual(guardadas.slice(1))
  })

  it('un corte corto: el «soltar» sale (control)', async () => {
    await encolar('release', { reason: 'averia' })
    alCabo(2 * MIN)
    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(envios).toHaveLength(1)
  })

  it('llegar, recoger, llegar a la puerta y entregar salen aunque pasen días (control)', async () => {
    for (const accion of ['arrived', 'pickup', 'arrived_customer', 'deliver']) await encolar(accion)
    alCabo(3 * 24 * 60 * MIN)
    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(envios).toHaveLength(4)
  })
})

describe('sin señal y el teléfono no puede guardar', () => {
  const sinEspacio = () =>
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('lleno', 'QuotaExceededError')
    })

  it('no dice que quedó en cola: lanza el fallo de red, como cualquier acción que no salió', async () => {
    sinEspacio()
    alEnviar = sinRed
    await expect(
      postTransition('order-1', 'deliver', { paymentReal: 'paid_cash' }),
    ).rejects.toThrow('Failed to fetch')
    expect(peekAll()).toEqual([])
    expect(getOptimistic()).toEqual({})
  })

  it('si mientras tanto entró otra cuenta, queda el aviso para quien tocó y no para la otra', async () => {
    sinEspacio()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let fallar: () => void = () => {}
    alEnviar = () =>
      new Promise((_, rej) => {
        fallar = () => rej(new TypeError('Failed to fetch'))
      })
    const resultado = postTransition('order-1', 'deliver', {}, { shortId: 'ABCD2345' })
    await vi.waitFor(() => expect(envios).toHaveLength(1))
    entra('driver-b')
    fallar()

    expect(await resultado).toBe('stale')
    expect(listDiscardedDeliveries()).toEqual([])
    entra('driver-a')
    expect(listDiscardedDeliveries()).toEqual([
      expect.objectContaining({ shortId: 'ABCD2345', persisted: false }),
    ])
    // La petición salió: no se sabe si llegó, y el aviso no puede afirmar que no se registró (CAX-D-004).
    render(<DiscardedDeliveriesNotice />)
    const aviso = screen.getByRole('alert').textContent
    expect(aviso).toContain('No sabemos si tu entrega de #ABCD2345 se registró')
    expect(aviso).not.toContain('no se registró')
  })
})

describe('el servidor niega el reenvío', () => {
  const noRecogido = async () => problema(409, 'El pedido no esta recogido')

  it.each([
    'paid_cash',
    'paid_prepaid',
  ])('ya estaba entregado (se perdió la respuesta; registrado %s): se retira sin avisar', async (registrado) => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = noRecogido
    alLeer = async () => detalle('delivered', registrado)
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual([])
  })

  const planeado = { paymentReal: 'paid_mixed', planned: { cashAmount: 10, yapeAmount: 40 } }

  it.each([
    ['otro reparto del que cobró: lo dice', { cashAmount: 20, yapeAmount: 30 }, 1],
    ['el reparto que cobró: nada que avisar (control)', { cashAmount: 10, yapeAmount: 40 }, 0],
  ])('un mixto «tal cual lo planeado» ya registrado con %s', async (_caso, registrado, avisos) => {
    await encolar('deliver', planeado)
    alEnviar = async () => problema(409, 'El pedido no esta recogido')
    alLeer = async () => detalle('delivered', 'paid_mixed', registrado)
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toHaveLength(avisos)
  })

  it('el reparto del plan no viaja: el servidor registra lo mismo que antes', async () => {
    const cuerpos: unknown[] = []
    const enviar = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (init.body) cuerpos.push(JSON.parse(String(init.body)))
      return enviar(url, init)
    })
    try {
      await encolar('deliver', planeado)
      alEnviar = async () => new Response('{"data":{}}')
      await flushQueue()
    } finally {
      vi.stubGlobal('fetch', enviar)
    }
    const cuerpo = { action: 'deliver', paymentReal: 'paid_mixed' }
    expect(cuerpos).toEqual([cuerpo, cuerpo])
  })

  it('ya estaba entregado, pero con otra forma de pago: lo dice', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = noRecogido
    alLeer = async () => detalle('delivered', 'paid_yape')
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()[0]?.detail).toContain('otra forma de pago')
  })

  it('no estaba entregado: se retira y avisa con el texto del servidor', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = async () => problema(409, 'El restaurante ya confirmó el pago')
    alLeer = async () => detalle('picked_up')
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()[0]?.detail).toBe('El restaurante ya confirmó el pago')
  })

  it('se cae la red al preguntar: se queda en la cola, pendiente', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = noRecogido
    alLeer = sinRed
    await flushQueue()
    expect(peekAll()).toHaveLength(1)
    expect(listDiscardedDeliveries()).toEqual([expect.objectContaining({ pending: true })])
  })

  it('un «no apareció» rechazado avisa, y no lo llama entrega', async () => {
    await encolar('no_show')
    alEnviar = async () => problema(409, 'Espera 5 minutos')
    alLeer = async () => detalle('picked_up')
    await flushQueue()
    render(<DiscardedDeliveriesNotice />)
    expect(screen.getByRole('alert').textContent).toContain(
      'Tu reporte de «no apareció» de #ABCD2345 no se registró: Espera 5 minutos',
    )
  })
})

describe('ya está hecho, pero no igual', () => {
  const negado = async () => problema(409, 'El pedido no esta recogido')

  it('cancelado por otro motivo: el «no apareció» no se registró, y avisa', async () => {
    await encolar('no_show')
    alEnviar = negado
    alLeer = async () => detalle('cancelled', null, { cancelReason: 'admin_cancelled' })
    await flushQueue()
    expect(listDiscardedDeliveries()).toEqual([expect.objectContaining({ action: 'no_show' })])
  })

  it('cancelado como «no apareció»: ya estaba, no avisa', async () => {
    await encolar('no_show')
    alEnviar = negado
    alLeer = async () => detalle('cancelled', null, { cancelReason: 'no_show' })
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it.each([
    [40, 10, 1],
    [10, 40, 0],
  ])('pago mixto registrado con %i en efectivo y %i en Yape: %i avisos', async (cash, yape, avisos) => {
    await encolar('deliver', { paymentReal: 'paid_mixed', cashAmount: 10, yapeAmount: 40 })
    alEnviar = negado
    alLeer = async () => detalle('delivered', 'paid_mixed', { cashAmount: cash, yapeAmount: yape })
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toHaveLength(avisos)
  })
})

describe('pago mixto entregado tal cual lo planeado', () => {
  it('la hoja no manda los importes: si ya estaba registrado, no avisa', async () => {
    await encolar('deliver', { paymentReal: 'paid_mixed' })
    alEnviar = async () => problema(409, 'El pedido no esta recogido')
    alLeer = async () => detalle('delivered', 'paid_mixed', { cashAmount: 10, yapeAmount: 40 })
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual([])
  })
})

describe('el servidor falla de forma pasajera', () => {
  it.each([
    401, 429, 500, 503,
  ])('%i: se queda en la cola y sale después con la misma clave', async (status) => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = async () => problema(status, 'pasajero')
    await flushQueue()
    expect(peekAll()).toHaveLength(1)
    expect(getOptimistic()).toEqual({ 'order-1': 'delivered' })
    expect(listDiscardedDeliveries()).toEqual([expect.objectContaining({ pending: true })])

    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(envios).toHaveLength(2)
    expect(envios[1]?.key).toBe(envios[0]?.key)
  })

  it('no adelanta lo que va detrás del mismo pedido, y sí lo de otro', async () => {
    await encolar('pickup')
    await encolar('deliver', { paymentReal: 'paid_cash' })
    await encolar('pickup', {}, 'order-2')
    alEnviar = async (path) =>
      path.includes('order-1') ? problema(503, 'caído') : new Response('{"data":{}}')
    await flushQueue()
    expect(envios.map((e) => e.path)).toEqual([
      '/driver/orders/order-1/transition',
      '/driver/orders/order-2/transition',
    ])
    expect(peekAll().map((i) => i.action)).toEqual(['pickup', 'deliver'])
  })

  it('avisa desde el principio de que aún no se confirma, no la suelta, y el aviso se va cuando entra', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = async () => problema(500, 'Error interno')
    for (let i = 0; i < 8; i++) await flushQueue()
    expect(peekAll()).toHaveLength(1)
    const { unmount } = render(<DiscardedDeliveriesNotice />)
    expect(screen.getByRole('alert').textContent).toContain(
      'Tu entrega de #ABCD2345 aún no se confirma. La app lo seguirá enviando. No vuelvas a cobrar.',
    )
    expect(screen.getByRole('alert').textContent).not.toContain('no se registró')
    unmount()

    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('una caída larga no pierde la entrega que va detrás de otra acción del mismo pedido, y avisa', async () => {
    await encolar('pickup')
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = async () => problema(503, 'caído')
    for (let i = 0; i < 8; i++) await flushQueue()
    expect(peekAll().map((i) => i.action)).toEqual(['pickup', 'deliver'])
    expect(listDiscardedDeliveries()).toEqual([expect.objectContaining({ pending: true })])

    envios.length = 0
    alEnviar = async () => new Response('{"data":{}}')
    await flushQueue()
    expect(envios).toHaveLength(2)
    expect(peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('cerrar el aviso de pendiente no lo hace volver en cada reintento', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = async () => problema(500, 'Error interno')
    for (let i = 0; i < 5; i++) await flushQueue()
    dismissDiscardedDelivery(listDiscardedDeliveries()[0]?.key ?? '')
    await flushQueue()
    expect(listDiscardedDeliveries()).toEqual([])
    expect(peekAll()).toHaveLength(1)
  })

  it('la entrega encolada cuando lo de delante ya llevaba muchos fallos también avisa', async () => {
    await encolar('pickup')
    alEnviar = async () => problema(503, 'caído')
    for (let i = 0; i < 6; i++) await flushQueue()
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = async () => problema(503, 'caído')
    await flushQueue()
    expect(listDiscardedDeliveries()).toEqual([expect.objectContaining({ pending: true })])
  })

  it('si la caída sigue, el aviso cerrado vuelve cada cuarenta fallos', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = async () => problema(500, 'Error interno')
    for (let i = 0; i < 5; i++) await flushQueue()
    dismissDiscardedDelivery(listDiscardedDeliveries()[0]?.key ?? '')
    for (let i = 5; i < 39; i++) await flushQueue()
    expect(listDiscardedDeliveries()).toEqual([])
    await flushQueue()
    expect(listDiscardedDeliveries()).toHaveLength(1)
  })

  it('un aviso de pendiente cuya entrega ya no está en la cola no se enseña (la envió otra pestaña)', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = async () => problema(500, 'Error interno')
    for (let i = 0; i < 5; i++) await flushQueue()
    expect(listDiscardedDeliveries()).toHaveLength(1)
    localStorage.clear()
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('si entra lo de delante y la entrega sigue en cola, el pedido se sigue viendo entregado', async () => {
    await encolar('pickup')
    await encolar('deliver', { paymentReal: 'paid_cash' })
    let n = 0
    alEnviar = async () => (n++ === 0 ? new Response('{"data":{}}') : problema(503, 'caído'))
    await flushQueue()
    expect(peekAll().map((i) => i.action)).toEqual(['deliver'])
    expect(getOptimistic()).toEqual({ 'order-1': 'delivered' })
  })
})

/** CAX-D-011: la página de error de un intermediario no es «sin red», ni un veredicto de la API. */
describe('un error HTTP que no viene de la API', () => {
  const pagina = (status: number) => async () =>
    new Response('<html>Bad gateway</html>', { status })

  it('502 en HTML repetido en un pedido: el otro avanza, el primero se conserva y se avisa', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    await encolar('pickup', {}, 'order-2')
    alEnviar = async (path) =>
      path.includes('order-1') ? pagina(502)() : new Response('{"data":{}}')
    for (let i = 0; i < 5; i++) await flushQueue()
    expect(peekAll().map((i) => i.orderId)).toEqual(['order-1'])
    expect(listDiscardedDeliveries()).toEqual([expect.objectContaining({ pending: true })])
  })

  it('el 404 del enrutador mientras se despliega no saca la entrega de la cola', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    alEnviar = pagina(404)
    alLeer = pagina(404)
    await flushQueue()
    expect(peekAll()).toHaveLength(1)
    expect(listDiscardedDeliveries()).toEqual([expect.objectContaining({ pending: true })])
  })

  it('el servidor niega el reenvío y al preguntarle responde un 502 en HTML: se queda, y sigue con los demás', async () => {
    await encolar('deliver', { paymentReal: 'paid_cash' })
    await encolar('pickup', {}, 'order-2')
    alEnviar = async (path) =>
      path.includes('order-1') ? problema(409, 'no') : new Response('{"data":{}}')
    alLeer = pagina(502)
    await flushQueue()
    expect(peekAll().map((i) => i.orderId)).toEqual(['order-1'])
    expect(listDiscardedDeliveries()).toEqual([expect.objectContaining({ pending: true })])
  })

  it('entregar con señal y recibir un 502 en HTML: queda en la cola, como antes', async () => {
    alEnviar = pagina(502)
    expect(await postTransition('order-1', 'deliver', { paymentReal: 'paid_cash' })).toBe('queued')
    expect(peekAll()).toHaveLength(1)
  })
})
