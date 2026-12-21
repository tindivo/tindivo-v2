// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-005, R3 de Codex (camino del GPS): «Llegué a la puerta» espera el fix de `quickPosition` y SOLO DESPUÉS entraba
 * en la protección de identidad de `postTransition`. Si A tocaba y entraba B mientras se esperaba el GPS, la
 * transición capturaba a B como dueño y podía salir firmada por B.
 *
 * La identidad y la época del gesto se fijan al tocar, antes del primer `await`. Si cambian antes del envío, la
 * transición es `stale`: sin POST, sin encolar y sin celebrar.
 *
 * Corren el gesto real de «Míos», `advanceOrder`, `transitions.ts` y `api.ts`. Se simulan `fetch`, la sesión de
 * Supabase, el GPS y el parche de la bandeja.
 */

class FakePointerEvent extends MouseEvent {
  pointerType: string
  pointerId: number
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.pointerType = init.pointerType ?? 'touch'
    this.pointerId = init.pointerId ?? 1
  }
}
vi.stubGlobal('PointerEvent', FakePointerEvent)
window.matchMedia = ((q: string) => ({
  matches: true,
  media: q,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: sesionActual } }) },
  }),
}))

type Enviada = { method: string; url: string; auth: string | null }
const enviadas: Enviada[] = []
let responder: () => Promise<Response> = async () => new Response('{"data":{}}')
vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
  enviadas.push({
    method: init.method ?? 'GET',
    url,
    auth: new Headers(init.headers).get('authorization'),
  })
  return responder()
})

/** El GPS: se queda esperando hasta `soltarGps()`. */
let soltarGps: () => void = () => {}
vi.mock('@/lib/geo', () => ({
  quickPosition: () =>
    new Promise((r) => {
      soltarGps = () => r({ lat: -9.1, lng: -78.1, accuracy_m: 5 })
    }),
}))

const hold = vi.fn()
const release = vi.fn(async (..._a: unknown[]) => {})
vi.mock('@/hooks/use-driver-orders', () => ({
  holdOrderPatch: (...a: unknown[]) => hold(...a),
  releaseOrderPatch: (...a: unknown[]) => release(...a),
}))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => () => {} }))
vi.mock('@/lib/orders/detail-cache', () => ({
  fetchOrderDetail: vi.fn(() => new Promise(() => {})),
  invalidateOrderDetail: vi.fn(),
}))
vi.mock('@/hooks/use-team', () => ({
  useTeam: () => ({ receivedRequests: [] }),
  getTransferRemaining: () => null,
}))
vi.mock('@/hooks/use-queue-lead', () => ({
  useDriverTimers: () => ({ queueLeadMinutes: 5, deliveryLateMinutes: 20 }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/components/driver-toast', () => ({ notifyDriverSuccess: vi.fn() }))

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { peekAll } = await import('@/lib/offline-queue')
const { MineTab } = await import('../mine-tab')

function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}

function bandejaConPedidoEnCamino() {
  return render(
    <MineTab
      mine={[
        {
          id: 'o1',
          short_id: 'ABCD2345',
          status: 'picked_up',
          driver_id: 'driver-a',
          created_at: '2026-12-20T00:00:00Z',
          order_amount: 20,
          delivery_fee: 5,
          payment_intent: 'pending_cash',
          estimated_ready_at: null,
          ready_early_used: null,
          arrived_at_customer_at: null,
          business: { name: 'Pollería', accent_color: 'f97316' },
        } as never,
      ]}
      loading={false}
      now={Date.parse('2026-12-20T00:20:00Z')}
      onChanged={async () => {}}
      courier={[]}
      onCourierChanged={() => {}}
    />,
  )
}

async function arrastraALaDerecha(container: HTMLElement) {
  const card = container.querySelector('[data-swipe-card]') as HTMLElement
  fireEvent.pointerDown(card, { clientX: 0, clientY: 0, button: 0 })
  fireEvent.pointerMove(card, { clientX: 300, clientY: 0 })
  fireEvent.pointerUp(card, { clientX: 300, clientY: 0 })
  await act(async () => {})
}
const visto = (container: HTMLElement) =>
  container.querySelector('[data-swipe-card] > span[aria-hidden].pointer-events-none')
const posts = () => enviadas.filter((e) => e.method === 'POST')

beforeEach(() => {
  localStorage.clear()
  enviadas.length = 0
  responder = async () => new Response('{"data":{}}')
  sesionActual = null
  hold.mockClear()
  release.mockClear()
  resetSessionScopeForTests()
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('D-005 · GPS: la llegada de A no sale a nombre de B', () => {
  it.each([
    ['responde bien', async (): Promise<Response> => new Response('{"data":{}}')],
    ['sin red', (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)('A arrastra «Llegué a la puerta», entra B mientras espera el GPS y el GPS llega (%s): ni POST, ni cola, ni visto', async (_caso, respuesta) => {
    entra('driver-a')
    responder = respuesta
    const { container } = bandejaConPedidoEnCamino()

    await arrastraALaDerecha(container)
    act(() => entra('driver-b'))
    await act(async () => soltarGps())
    await act(async () => {})

    expect(posts()).toEqual([])
    expect(peekAll()).toEqual([])
    expect(visto(container)).toBeNull()
    expect(release).toHaveBeenCalledWith('o1', false)
  })

  it('sin cambio de cuenta, la llegada sale con el token de A y se queda el visto (control)', async () => {
    entra('driver-a')
    const { container } = bandejaConPedidoEnCamino()

    await arrastraALaDerecha(container)
    await act(async () => soltarGps())
    await act(async () => {})

    expect(posts()).toEqual([
      expect.objectContaining({
        url: expect.stringContaining('/driver/orders/o1/transition'),
        auth: 'Bearer tok-driver-a',
      }),
    ])
    expect(visto(container)).not.toBeNull()
  })
})
