// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * La ficha del pedido con un cambio de cuenta en medio (revisión ajena del lote D, puntos 2 y 3).
 *
 * - Punto 2: A confirma la entrega, entra B y la petición responde: B no ve el aviso «entregado · Cobraste S/ …» ni
 *   nada del pedido de A.
 * - Punto 3: una lectura del detalle que salió con A y responde con B dentro no se pinta.
 *
 * Corren la ficha, la cola (`transitions.ts`) y `api.ts` reales; se simulan `fetch`, la sesión de Supabase, las
 * piezas visuales y el formulario de cobro.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
const canal = { on: () => canal, subscribe: () => canal }
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: sesionActual } }) },
    channel: () => canal,
    removeChannel: async () => {},
  }),
}))

type Pendiente = { resolve: (r: Response) => void; reject: (e: unknown) => void }
const lecturas: Pendiente[] = []
let alEnviar: () => Promise<Response> = async () => new Response('{"data":{}}')
const enviados: string[] = []
vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
  if ((init.method ?? 'GET') === 'GET') {
    return new Promise<Response>((resolve, reject) => {
      lecturas.push({ resolve, reject })
    })
  }
  enviados.push(url)
  return alEnviar()
})

const notifyDriverSuccess = vi.fn()
vi.mock('@/components/driver-toast', () => ({
  notifyDriverSuccess: (m: string) => notifyDriverSuccess(m),
}))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => () => {} }))
/** El GPS de «¡He llegado al domicilio!»: se queda esperando hasta `soltarGps()`. */
let soltarGps: () => void = () => {}
vi.mock('@/lib/geo', () => ({
  quickPosition: () =>
    new Promise((r) => {
      soltarGps = () => r({ lat: -9.1, lng: -78.1, accuracy_m: 5 })
    }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))
vi.mock('@/hooks/use-driver-orders', () => ({
  useDriverOrders: () => ({ hasOverdueAvailable: false, mySlots: 0 }),
}))
vi.mock('@/hooks/use-now', () => ({ useNow: () => Date.parse('2026-12-20T00:20:00Z') }))
for (const ruta of [
  '@/components/order/business-card',
  '@/components/order/change-heads-up',
  '@/components/order/delivered-screen',
  '@/components/order/destination-card',
  '@/components/order/incident-sheet',
  '@/components/order/moment-picked-up',
  '@/components/order/order-detail',
  '@/components/order/preview-section',
  '@/components/order/status-hero',
  '@/components/order/wait-timer',
]) {
  vi.doMock(ruta, () => ({
    BusinessCard: () => null,
    ChangeHeadsUp: () => null,
    DeliveredScreen: () => null,
    DestinationCard: () => null,
    IncidentSheet: () => null,
    MomentPickedUp: () => null,
    OrderDetail: () => null,
    PreviewSection: () => null,
    StatusHero: () => null,
    WaitTimer: () => null,
  }))
}
/** El formulario de cobro, reducido a lo que importa aquí: qué pide y la relectura. */
vi.mock('@/components/order/order-sheets', () => ({
  OrderSheets: (p: {
    onAct: (a: string, params: Record<string, unknown>) => Promise<boolean>
    onReload: () => Promise<void>
  }) => (
    <div>
      <button type="button" onClick={() => void p.onAct('deliver', { paymentReal: 'paid_cash' })}>
        entregar
      </button>
      <button type="button" onClick={() => void p.onReload()}>
        recargar
      </button>
    </div>
  ),
}))

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { peekAll } = await import('@/lib/offline-queue')
const { default: PedidoPage } = await import('../[id]/page')

function detalle(shortId: string, customerName: string) {
  return new Response(
    JSON.stringify({
      data: {
        order: {
          id: 'ord-1',
          shortId,
          customerName,
          status: 'picked_up',
          arrivedAtCustomerAt: '2026-12-20T00:15:00Z',
          isManual: false,
          paymentIntent: 'pending_cash',
          orderAmount: 20,
          deliveryFee: 5,
          cashAmount: null,
          deliveryCoordinatesLat: -9.1,
          deliveryCoordinatesLng: -78.1,
        },
        business: { name: 'Pollería' },
        isPreview: false,
      },
    }),
  )
}
const DE_A = /AAAA2345|Ana|S\//

/** `use(params)` con una promesa ya resuelta: React la lee sin suspender. */
const params = Object.assign(Promise.resolve({ id: 'ord-1' }), {
  status: 'fulfilled',
  value: { id: 'ord-1' },
})

function entraDirecto(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}

beforeEach(() => {
  localStorage.clear()
  lecturas.length = 0
  enviados.length = 0
  notifyDriverSuccess.mockClear()
  alEnviar = async () => new Response('{"data":{}}')
  resetSessionScopeForTests()
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('punto 2 · la ficha: el éxito de A no se le muestra a B', () => {
  it.each([
    ['responde bien', async () => new Response('{"data":{}}')],
    ['falla por red (se encola)', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)('A confirma, entra B directamente y la petición %s: B no ve el número ni el importe', async (_caso, respuesta) => {
    entraDirecto('driver-a')
    render(<PedidoPage params={params} />)
    await vi.waitFor(() => expect(lecturas).toHaveLength(1))
    await act(async () => lecturas[0]?.resolve(detalle('AAAA2345', 'Ana')))
    expect(document.body.textContent).toContain('Ana')

    let soltar: () => void = () => {}
    alEnviar = () =>
      new Promise<Response>((res, rej) => {
        soltar = () => {
          respuesta().then(res, rej)
        }
      })
    fireEvent.click(screen.getByRole('button', { name: 'entregar' }))
    await vi.waitFor(() => expect(enviados).toHaveLength(1))

    act(() => entraDirecto('driver-b'))
    await act(async () => soltar())
    await act(async () => {})

    expect(notifyDriverSuccess).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toMatch(DE_A)
    expect(peekAll().every((i) => i.ownerId === 'driver-a')).toBe(true)
  })
})

describe('punto 3 · la ficha: una lectura que salió con A no se pinta con B', () => {
  it('la carga de A responde con B dentro: no se pinta; B ve lo que le diga su propia lectura', async () => {
    entraDirecto('driver-a')
    render(<PedidoPage params={params} />)
    await vi.waitFor(() => expect(lecturas).toHaveLength(1))

    act(() => entraDirecto('driver-b'))
    await act(async () => lecturas[0]?.resolve(detalle('AAAA2345', 'Ana')))
    expect(document.body.textContent).not.toMatch(DE_A)

    // La lectura de B (el pedido no es suyo): «ya no está disponible», nada de A.
    await vi.waitFor(() => expect(lecturas).toHaveLength(2))
    await act(async () =>
      lecturas[1]?.resolve(
        new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'not_found',
            status: 404,
            code: 'not_found',
            detail: 'Pedido no encontrado',
          }),
          { status: 404 },
        ),
      ),
    )
    expect(screen.getByText('Este pedido ya no está disponible')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(DE_A)
  })

  it('la relectura de A (onReload) responde con B dentro: no se pinta', async () => {
    entraDirecto('driver-a')
    render(<PedidoPage params={params} />)
    await vi.waitFor(() => expect(lecturas).toHaveLength(1))
    await act(async () => lecturas[0]?.resolve(detalle('AAAA2345', 'Ana')))
    fireEvent.click(screen.getByRole('button', { name: 'recargar' }))
    await vi.waitFor(() => expect(lecturas).toHaveLength(2))

    act(() => entraDirecto('driver-b'))
    await act(async () => lecturas[1]?.resolve(detalle('AAAA2345', 'Ana')))

    expect(document.body.textContent).not.toMatch(DE_A)
  })
})

describe('D-005, R3 · la ficha: la llegada de A no sale a nombre de B mientras espera el GPS', () => {
  function enCamino() {
    return new Response(
      JSON.stringify({
        data: {
          order: {
            id: 'ord-1',
            shortId: 'AAAA2345',
            customerName: 'Ana',
            status: 'picked_up',
            arrivedAtCustomerAt: null,
            isManual: false,
            paymentIntent: 'pending_cash',
            orderAmount: 20,
            deliveryFee: 5,
            cashAmount: null,
            deliveryCoordinatesLat: -9.1,
            deliveryCoordinatesLng: -78.1,
          },
          business: { name: 'Pollería' },
          isPreview: false,
        },
      }),
    )
  }

  it.each([
    ['responde bien', async () => new Response('{"data":{}}')],
    ['sin red', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)('A pulsa «¡He llegado al domicilio!», entra B y el GPS llega (%s): ni POST ni cola', async (_caso, respuesta) => {
    entraDirecto('driver-a')
    alEnviar = respuesta
    render(<PedidoPage params={params} />)
    await vi.waitFor(() => expect(lecturas).toHaveLength(1))
    await act(async () => lecturas[0]?.resolve(enCamino()))

    fireEvent.click(screen.getByRole('button', { name: /He llegado al domicilio/ }))
    act(() => entraDirecto('driver-b'))
    await act(async () => soltarGps())
    await act(async () => {})

    expect(enviados).toEqual([])
    expect(peekAll()).toEqual([])
    expect(notifyDriverSuccess).not.toHaveBeenCalled()
  })

  it('sin cambio de cuenta, la llegada sale (control)', async () => {
    entraDirecto('driver-a')
    render(<PedidoPage params={params} />)
    await vi.waitFor(() => expect(lecturas).toHaveLength(1))
    await act(async () => lecturas[0]?.resolve(enCamino()))

    fireEvent.click(screen.getByRole('button', { name: /He llegado al domicilio/ }))
    await act(async () => soltarGps())
    await vi.waitFor(() => expect(enviados).toHaveLength(1))
    expect(enviados[0]).toContain('/driver/orders/ord-1/transition')
  })
})
