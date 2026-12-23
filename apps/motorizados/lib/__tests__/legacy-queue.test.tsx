// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-006 (R2 de la versión final, lote D): una entrega encolada por la versión anterior de la app (sin `ownerId`)
 * quedaba oculta para siempre: no se enviaba con ninguna sesión, no contaba como pendiente, su optimista v1 quedaba
 * inerte y no había aviso. El motorizado perdía la señal de que su entrega física seguía sin registrarse.
 *
 * Ahora, con sesión, se le pregunta al servidor por ese pedido con la lectura que ya usa el motorizado (solo el
 * asignado la obtiene; a los demás les llega 404):
 *
 * - suyo y aún sin hacer: se adopta (se le pone su `ownerId`), cuenta como pendiente y se reenvía por el camino normal
 *   con su clave original;
 * - suyo y ya en ese estado o uno posterior: se retira como hecho, sin reenviar (la ruta de transición no es
 *   idempotente: a un pedido ya entregado le respondería 409);
 * - no es suyo: se conserva intacto y oculto, sin reenviarse bajo una cuenta no comprobada.
 *
 * Mientras quede alguno sin resolver, un aviso genérico, sin número de pedido ni datos.
 *
 * Verificación de cierre de Codex: entrega v1 y su optimista v1; actualizar y reconectar → aviso y una vía de
 * resolución que no pierde el pendiente, no divulga datos ajenos y no duplica la entrega.
 *
 * No se sustituye el cliente HTTP: corre el `api.ts` real y se mira cada `fetch`.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
vi.mock('../supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: sesionActual } }) },
  }),
}))

type Peticion = {
  method: string
  path: string
  auth: string | null
  key: string | null
  body: unknown
}
const peticiones: Peticion[] = []
let alLeer: () => Promise<Response> = async () => new Response('{}', { status: 500 })
let alEnviar: () => Promise<Response> = async () => new Response('{"data":{}}')
vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
  const h = new Headers(init.headers)
  const method = init.method ?? 'GET'
  peticiones.push({
    method,
    path: new URL(url).pathname.replace('/api/v1', ''),
    auth: h.get('authorization'),
    key: h.get('idempotency-key'),
    body: init.body ? JSON.parse(String(init.body)) : null,
  })
  return method === 'GET' ? alLeer() : alEnviar()
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('../session-scope')
const { flushQueue } = await import('../transitions')
const { reconcileWithOrder } = await import('../reconcile')
const queue = await import('../offline-queue')
const { listDiscardedDeliveries, resetDiscardedDeliveriesMemoryForTests } = await import(
  '../discarded-deliveries'
)
const { DiscardedDeliveriesNotice } = await import('@/components/discarded-deliveries-notice')
const { useOnline } = await import('@/hooks/use-online')

const OUTBOX = 'tindivo.drv.outbox.v1'
const OPTIMISTA_V1 = 'tindivo.drv.optimistic.v1'
const ENTREGA_V1 = {
  key: 'clave-v1',
  orderId: 'order-v',
  action: 'deliver',
  params: { paymentReal: 'paid_cash' },
  ts: 1,
}
const AVISO =
  'Hay una acción guardada de una versión anterior de la app. Si es tuya, revisa tus pedidos.'

function detalle(
  status: string,
  extra: Record<string, unknown> = {},
  pedido: Record<string, unknown> = {},
) {
  return new Response(
    JSON.stringify({
      data: {
        order: {
          id: 'order-v',
          shortId: 'VVVV2345',
          status,
          arrivedAtCustomerAt: '2026-12-20T00:15:00Z',
          ...pedido,
        },
        isPreview: false,
        ...extra,
      },
    }),
  )
}
const noEncontrado = () =>
  new Response(
    JSON.stringify({
      type: 'about:blank',
      title: 'not_found',
      status: 404,
      code: 'not_found',
      detail: 'Pedido no encontrado',
    }),
    { status: 404 },
  )

function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(null)
  bindSessionOwner(id)
}
const lecturas = () => peticiones.filter((p) => p.method === 'GET')
const envios = () => peticiones.filter((p) => p.method === 'POST')

beforeEach(() => {
  localStorage.clear()
  // Lo que dejó la versión anterior en el navegador: la entrega sin dueño y su optimista v1.
  localStorage.setItem(OUTBOX, JSON.stringify([ENTREGA_V1]))
  localStorage.setItem(OPTIMISTA_V1, JSON.stringify({ 'order-v': 'delivered' }))
  peticiones.length = 0
  alLeer = async () => new Response('{}', { status: 500 })
  alEnviar = async () => new Response('{"data":{}}')
  sesionActual = null
  resetDiscardedDeliveriesMemoryForTests()
  queue.resetLegacyChecksForTests()
  resetSessionScopeForTests()
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('D-006 · aviso mientras quede una acción heredada sin resolver', () => {
  it('con sesión se ve un aviso genérico, sin número ni datos del pedido; sin sesión no', () => {
    const sinSesion = render(<DiscardedDeliveriesNotice />)
    expect(sinSesion.container.textContent).not.toContain(AVISO)
    sinSesion.unmount()

    entra('driver-a')
    const { container } = render(<DiscardedDeliveriesNotice />)
    expect(container.textContent).toContain(AVISO)
    expect(container.textContent).not.toMatch(/order-v|VVVV2345|#|S\//)
    // El optimista v1 sigue en el navegador, pero no se aplica: sin dueño comprobado podría ser de otra cuenta.
    expect(localStorage.getItem(OPTIMISTA_V1)).not.toBeNull()
    expect(queue.getOptimistic()).toEqual({})
  })

  it('mientras se le pregunta al servidor el aviso se ve; con su 404 desaparece para esa cuenta', async () => {
    entra('driver-b')
    let responder: (r: Response) => void = () => {}
    alLeer = () =>
      new Promise((r) => {
        responder = r
      })
    const aviso = render(<DiscardedDeliveriesNotice />)
    const vaciado = flushQueue()
    await vi.waitFor(() => expect(lecturas()).toHaveLength(1))
    expect(aviso.container.textContent).toContain(AVISO)

    await act(async () => {
      responder(noEncontrado())
      await vaciado
    })
    expect(aviso.container.textContent).not.toContain(AVISO)
  })
})

describe('D-006 · recuperación de la entrega heredada al reconectar', () => {
  it('es suya y aún está en reparto: se adopta y se reenvía una vez, con SU token y la clave original; el aviso se va', async () => {
    entra('driver-a')
    alLeer = async () => detalle('picked_up')
    const aviso = render(<DiscardedDeliveriesNotice />)

    await act(() => flushQueue())

    expect(lecturas()).toEqual([
      expect.objectContaining({ path: '/driver/orders/order-v', auth: 'Bearer tok-driver-a' }),
    ])
    expect(envios()).toEqual([
      {
        method: 'POST',
        path: '/driver/orders/order-v/transition',
        auth: 'Bearer tok-driver-a',
        key: 'clave-v1',
        body: { action: 'deliver', paymentReal: 'paid_cash' },
      },
    ])
    expect(queue.peekAll()).toEqual([])
    expect(aviso.container.textContent).not.toContain(AVISO)
  })

  it('es suya pero el reenvío falla por red: queda adoptada, cuenta como pendiente y conserva su clave', async () => {
    entra('driver-a')
    alLeer = async () => detalle('picked_up')
    alEnviar = () => Promise.reject(new TypeError('Failed to fetch'))

    await flushQueue()

    expect(queue.peekAll()).toEqual([
      expect.objectContaining({ key: 'clave-v1', ownerId: 'driver-a', orderId: 'order-v' }),
    ])
    expect(queue.queueSize()).toBe(1)
  })

  it('adoptada y pendiente de reenvío: el tablero la pinta en el estado siguiente y el aviso sigue hasta enviarla', async () => {
    entra('driver-a')
    alLeer = async () => detalle('picked_up')
    alEnviar = () => Promise.reject(new TypeError('Failed to fetch'))
    const aviso = render(<DiscardedDeliveriesNotice />)

    await act(() => flushQueue())

    // `getOptimistic` es lo que el tablero pinta encima del estado del servidor (`recombine`).
    expect(queue.getOptimistic()).toEqual({ 'order-v': 'delivered' })
    expect(aviso.container.textContent).toContain(AVISO)

    alEnviar = async () => new Response('{"data":{}}')
    await act(() => flushQueue())
    expect(queue.peekAll()).toEqual([])
    expect(queue.getOptimistic()).toEqual({})
    expect(aviso.container.textContent).not.toContain(AVISO)
  })

  it('es suya y ya está entregada: se retira como hecha, sin reenviar ni avisar de rechazo', async () => {
    entra('driver-a')
    alLeer = async () => detalle('delivered', {}, { paymentReal: 'paid_cash' })
    const aviso = render(<DiscardedDeliveriesNotice />)

    await act(() => flushQueue())

    expect(envios()).toEqual([])
    expect(queue.peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual([])
    expect(aviso.container.textContent).not.toContain(AVISO)
  })

  // CAX-D-003: estar en el mismo estado no es ser el mismo hecho. Lo que difiere se dice; lo que coincide, no.
  it.each([
    [
      'entregado con otro método',
      { action: 'deliver', params: { paymentReal: 'paid_cash' } },
      ['delivered', { paymentReal: 'paid_yape' }],
      'con otra forma de pago',
    ],
    [
      'entregado con otro reparto mixto',
      { action: 'deliver', params: { paymentReal: 'paid_mixed', cashAmount: 10, yapeAmount: 40 } },
      ['delivered', { paymentReal: 'paid_mixed', cashAmount: 40, yapeAmount: 10 }],
      'con otra forma de pago',
    ],
    [
      'el mismo reparto mixto',
      { action: 'deliver', params: { paymentReal: 'paid_mixed', cashAmount: 10, yapeAmount: 40 } },
      ['delivered', { paymentReal: 'paid_mixed', cashAmount: 10, yapeAmount: 40 }],
      null,
    ],
    [
      '«no apareció» y lo canceló el admin',
      { action: 'no_show', params: {} },
      ['cancelled', { cancelReason: 'admin_cancelled' }],
      'por otro motivo',
    ],
    [
      '«no apareció» y así figura',
      { action: 'no_show', params: {} },
      ['cancelled', { cancelReason: 'no_show' }],
      null,
    ],
  ] as const)('es suya y ya está hecha, %s: se retira sin reenviar y solo avisa si difiere', async (_caso, accion, [
    estado,
    pedido,
  ], aviso) => {
    localStorage.setItem(OUTBOX, JSON.stringify([{ ...ENTREGA_V1, ...accion }]))
    entra('driver-a')
    alLeer = async () => detalle(estado, {}, pedido)

    await flushQueue()

    expect(envios()).toEqual([])
    expect(queue.peekAll()).toEqual([])
    expect(listDiscardedDeliveries()).toEqual(
      aviso
        ? [
            expect.objectContaining({
              ownerId: 'driver-a',
              shortId: 'VVVV2345',
              detail: expect.stringContaining(aviso),
            }),
          ]
        : [],
    )
  })

  it('no es suya (404): se conserva intacta, no se reenvía y ya no le avisa a esa cuenta', async () => {
    entra('driver-b')
    alLeer = async () => noEncontrado()
    const aviso = render(<DiscardedDeliveriesNotice />)

    await act(() => flushQueue())

    expect(envios()).toEqual([])
    expect(queue.peekAll()).toEqual([ENTREGA_V1])
    expect(queue.queueSize()).toBe(0)
    expect(queue.getOptimistic()).toEqual({})
    expect(aviso.container.textContent).not.toContain(AVISO)

    // No vuelve a preguntar en cada sondeo con la misma cuenta.
    await act(() => flushQueue())
    expect(lecturas()).toHaveLength(1)
  })

  it('tomable y sin asignar (vista previa): no es suya, se conserva, no se reenvía y no avisa', async () => {
    entra('driver-b')
    alLeer = async () => detalle('waiting_driver', { isPreview: true })
    const aviso = render(<DiscardedDeliveriesNotice />)

    await act(() => flushQueue())

    expect(envios()).toEqual([])
    expect(queue.peekAll()).toEqual([ENTREGA_V1])
    expect(aviso.container.textContent).not.toContain(AVISO)
  })

  it('un «soltar» heredado de un pedido suyo está vencido: se retira sin POST y se le dice que sigue a su cargo', async () => {
    const soltar = { ...ENTREGA_V1, key: 'soltar-v1', action: 'release', params: {} }
    localStorage.setItem(OUTBOX, JSON.stringify([soltar]))
    entra('driver-a')
    alLeer = async () => detalle('heading_to_restaurant')
    const aviso = render(<DiscardedDeliveriesNotice />)

    await act(() => flushQueue())

    expect(envios()).toEqual([])
    expect(queue.peekAll()).toEqual([])
    expect(aviso.container.textContent).not.toContain(AVISO)
    expect(aviso.container.textContent).toContain('No se soltó el pedido #VVVV2345')
  })

  it('una acción heredada que no se sabe reconciliar, aunque sea suya, se conserva sin avisar', async () => {
    const rara = { ...ENTREGA_V1, key: 'rara-v1', action: 'accion_desconocida', params: {} }
    localStorage.setItem(OUTBOX, JSON.stringify([rara]))
    entra('driver-a')
    alLeer = async () => detalle('picked_up')
    const aviso = render(<DiscardedDeliveriesNotice />)

    await act(() => flushQueue())

    expect(envios()).toEqual([])
    expect(queue.peekAll()).toEqual([rara])
    expect(aviso.container.textContent).not.toContain(AVISO)
  })

  it('la lectura falla por red: se conserva y se vuelve a preguntar en el siguiente intento', async () => {
    entra('driver-a')
    alLeer = () => Promise.reject(new TypeError('Failed to fetch'))
    await flushQueue()
    expect(queue.peekAll()).toEqual([ENTREGA_V1])

    alLeer = async () => detalle('picked_up')
    await flushQueue()
    expect(envios()).toHaveLength(1)
    expect(queue.peekAll()).toEqual([])
  })

  it('502 en HTML al preguntar por un pedido: los demás se resuelven, y lo suyo no se adelanta (CAX-D-011)', async () => {
    const suyo = { ...ENTREGA_V1, key: 'detras', ownerId: 'driver-a' }
    const otro = { ...ENTREGA_V1, key: 'otro-v1', orderId: 'order-w' }
    localStorage.setItem(OUTBOX, JSON.stringify([ENTREGA_V1, suyo, otro]))
    entra('driver-a')
    let n = 0
    alLeer = async () =>
      n++ === 0 ? new Response('<html>Bad gateway</html>', { status: 502 }) : detalle('picked_up')

    await flushQueue()

    expect(envios().map((e) => e.key)).toEqual(['otro-v1'])
    expect(queue.peekAll().map((i) => i.key)).toEqual(['clave-v1', 'detras'])
  })

  it('la cuenta cambia mientras se pregunta: no se adopta bajo la nueva', async () => {
    entra('driver-a')
    let responder: (r: Response) => void = () => {}
    alLeer = () =>
      new Promise((r) => {
        responder = r
      })
    const vaciado = flushQueue()
    await vi.waitFor(() => expect(lecturas()).toHaveLength(1))
    entra('driver-b')
    responder(detalle('picked_up'))
    await vaciado

    expect(envios()).toEqual([])
    expect(queue.peekAll()).toEqual([ENTREGA_V1])
  })

  it('sin sesión no se pregunta ni se envía nada', async () => {
    await flushQueue()
    expect(peticiones).toEqual([])
    expect(queue.peekAll()).toEqual([ENTREGA_V1])
  })
})

describe('D-006 · la heredada pone en marcha el vaciado', () => {
  it('al saberse el dueño, con solo una acción heredada en la cola, se pregunta al servidor sin esperar al sondeo', async () => {
    alLeer = async () => detalle('picked_up')
    renderHook(() => useOnline())
    await act(async () => {})
    expect(peticiones).toEqual([])

    await act(async () => entra('driver-a'))
    await vi.waitFor(() => expect(envios()).toHaveLength(1))
    expect(queue.peekAll()).toEqual([])
  })
})

describe('D-006 · reconcileWithOrder: ya hecho, por hacer o ajeno', () => {
  const d = (status: string, arrivedAtCustomerAt: string | null = null, isPreview = false) => ({
    isPreview,
    order: {
      status,
      arrivedAtCustomerAt,
      paymentReal: 'paid_cash',
      cashAmount: null,
      yapeAmount: null,
      cancelReason: 'no_show',
    },
  })
  it.each([
    ['arrived', d('heading_to_restaurant'), 'adopt'],
    ['arrived', d('waiting_at_restaurant'), 'done'],
    ['pickup', d('waiting_at_restaurant'), 'adopt'],
    ['pickup', d('picked_up'), 'done'],
    ['pickup', d('delivered'), 'done'],
    ['arrived_customer', d('picked_up'), 'adopt'],
    ['arrived_customer', d('picked_up', '2026-12-20T00:15:00Z'), 'done'],
    ['deliver', d('picked_up'), 'adopt'],
    ['deliver', d('delivered'), 'done'],
    ['no_show', d('picked_up'), 'adopt'],
    ['no_show', d('cancelled'), 'done'],
    // Tomar nunca se reenvía: si ya es suyo, está hecho.
    ['take', d('heading_to_restaurant'), 'done'],
    // Vista previa: tomable y sin asignar, no es suyo.
    ['deliver', d('waiting_driver', null, true), 'keep'],
    // Soltar de hace horas está vencido: se retira sin reenviar.
    ['release', d('heading_to_restaurant'), 'different'],
    ['release', d('waiting_at_restaurant'), 'different'],
    ['release', d('picked_up'), 'done'],
    ['release', d('delivered'), 'done'],
    // Una acción que no se sabe reconciliar se queda.
    ['accion_desconocida', d('picked_up'), 'keep'],
  ] as const)('%s con %o → %s', (action, detail, esperado) => {
    const item = { action, params: { paymentReal: 'paid_cash' } }
    expect(reconcileWithOrder(item, detail)).toMatchObject({ verdict: esperado })
  })
})

describe('revisión ajena, segunda pasada, punto 2 · gemelo de M13 en la resolución de la heredada', () => {
  it('la sesión de Supabase ya es B aunque el dueño resuelto siga siendo A: no se pregunta con el token de B ni se adopta a nombre de A', async () => {
    entra('driver-a')
    // Sin `bindSessionOwner`: solo la lectura de la sesión dice B.
    sesionActual = { user: { id: 'driver-b' }, access_token: 'tok-driver-b' }
    alLeer = async () => detalle('picked_up')

    await flushQueue()

    expect(peticiones.filter((p) => p.auth === 'Bearer tok-driver-b')).toEqual([])
    expect(peticiones).toEqual([])
    expect(queue.peekAll()).toEqual([ENTREGA_V1])
  })
})

describe('lo que va detrás de un heredado sin consultar espera, aunque se preguntara antes por otro', () => {
  it('se cae la red al preguntar por otro pedido: la entrega no se adelanta a su recojo', async () => {
    const recojo = { key: 'recojo-2', orderId: 'order-2', action: 'pickup', params: {}, ts: 2 }
    localStorage.setItem(OUTBOX, JSON.stringify([ENTREGA_V1, recojo]))
    entra('driver-a')
    queue.enqueue({
      key: 'entrega-2',
      orderId: 'order-2',
      action: 'deliver',
      params: { paymentReal: 'paid_cash' },
      ts: 3,
      ownerId: 'driver-a',
    })
    alLeer = () => Promise.reject(new TypeError('Failed to fetch'))
    await flushQueue()
    expect(lecturas()).toHaveLength(1)
    expect(envios()).toEqual([])
    expect(queue.peekAll().map((i) => i.key)).toEqual(['clave-v1', 'recojo-2', 'entrega-2'])
  })
})
