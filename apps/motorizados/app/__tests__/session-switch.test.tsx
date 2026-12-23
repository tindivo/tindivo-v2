// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-005, causa raíz: de A a B en el mismo navegador sin pasar por «sin sesión».
 *
 * Integración del layout real: `SessionBoundary` (layout raíz) → layout de `(driver)` → `DriverShell` → la bandeja
 * (`Home`). A tiene su bandeja a la vista, una hoja de cobro abierta, una lectura del board y otra del detalle en vuelo,
 * y una llegada a la puerta esperando el GPS. Entra B directamente, y después responde todo lo de A.
 *
 * Nada de A queda en pantalla ni en los stores, y nada sale a nombre de B.
 *
 * Corren los stores, la cola, `api.ts` y los componentes reales. Se simulan Supabase, `fetch`, el GPS, el sonido, la
 * navegación de Next y el formulario de cobro (`OrderSheets`), reducido a lo que pinta del pedido.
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
HTMLElement.prototype.animate = (() => ({})) as never

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
const quien = () => sesionActual?.user.id ?? null
const authListeners = new Set<(e: string, s: Sesion) => void>()

type Pendiente<T> = { de: string | null; resolve: (v: T) => void }
const lecturasOrders: Pendiente<{ data: unknown[] | null; error: unknown }>[] = []
const canal = { on: () => canal, subscribe: () => canal }
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({ data: { session: sesionActual } }),
      onAuthStateChange: (cb: (e: string, s: Sesion) => void) => {
        authListeners.add(cb)
        return { data: { subscription: { unsubscribe: () => authListeners.delete(cb) } } }
      },
    },
    realtime: { setAuth: () => {} },
    channel: () => canal,
    removeChannel: async () => {},
    rpc: async () => ({ data: [] }),
    from: (tabla: string) => {
      const de = quien()
      if (tabla === 'drivers') {
        return {
          select: () => ({
            maybeSingle: async () => ({
              data: de
                ? { id: `drv-${de}`, full_name: de === 'a' ? 'Andrés Alva' : 'Beto Bravo' }
                : null,
            }),
          }),
        }
      }
      if (tabla === 'app_settings') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }
      }
      return {
        select: () => ({
          order: () => ({
            limit: () =>
              new Promise((resolve) => {
                lecturasOrders.push({ de, resolve })
              }),
          }),
        }),
      }
    },
  }),
}))

/** La API: las lecturas de fondo responden solas (vacías); el detalle del pedido espera. Los POST se apuntan. */
const lecturasDetalle: Pendiente<Response>[] = []
/** El tablero de Entregas de A: vive en el estado de `Home` (`useCourierBoard`), no en un store de módulo. */
const lecturasEntregasDeA: Pendiente<Response>[] = []
const posts: { url: string; auth: string | null }[] = []
const vacio: Record<string, unknown> = {
  '/driver/team': { teamOrders: [], sentRequests: [], receivedRequests: [] },
  '/driver/courier-orders': { available: [], mine: [], maxActivePerDriver: 2 },
  '/driver/availability': { available: true, withinSchedule: true },
  '/driver/cash-settlements': { businesses: [] },
  '/driver/courier-debt': { items: [] },
}
vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
  const auth = new Headers(init.headers).get('authorization')
  const path = new URL(url).pathname.replace('/api/v1', '')
  if ((init.method ?? 'GET') !== 'GET') {
    posts.push({ url: path, auth })
    return Promise.resolve(new Response('{"data":{}}'))
  }
  if (path === '/driver/courier-orders' && auth === 'Bearer tok-a') {
    return new Promise<Response>((resolve) => {
      lecturasEntregasDeA.push({ de: 'a', resolve })
    })
  }
  if (path in vacio) return Promise.resolve(new Response(JSON.stringify({ data: vacio[path] })))
  return new Promise<Response>((resolve) => {
    lecturasDetalle.push({ de: auth?.replace('Bearer tok-', '') ?? null, resolve })
  })
})

let soltarGps: () => void = () => {}
vi.mock('@/lib/geo', () => ({
  quickPosition: () =>
    new Promise((r) => {
      soltarGps = () => r({ lat: -9.1, lng: -78.1, accuracy_m: 5 })
    }),
}))
vi.mock('@/lib/sound', () => ({
  createDriverAudioTrigger: () => () => {},
  playCourierChime: () => {},
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/',
}))
vi.mock('@/components/order/order-sheets', () => ({
  OrderSheets: (p: {
    detail: { order: { shortId: string; customerName: string } }
    onReload: () => Promise<void>
  }) => (
    <div role="dialog" aria-label="Hoja del pedido">
      <span>
        #{p.detail.order.shortId} {p.detail.order.customerName}
      </span>
      <button type="button" onClick={() => void p.onReload().catch(() => {})}>
        recargar
      </button>
    </div>
  ),
}))

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { getOptimistic, peekAll } = await import('@/lib/offline-queue')
const { SessionBoundary } = await import('@/components/session-boundary')
const { default: DriverLayout } = await import('../(driver)/layout')
const { default: MotorizadoPage } = await import('../(driver)/page')
const { useDriverOrders } = await import('@/hooks/use-driver-orders')

/** Lo que guarda el store de la bandeja, TODO, aunque ninguna pestaña lo pinte (las filas de A no son «mías» de B). */
function SondaDelStore() {
  const b = useDriverOrders(Date.parse('2026-12-20T00:20:00Z'))
  return (
    <pre hidden>
      {JSON.stringify({ orders: b.orders, myDriverId: b.myDriverId, myName: b.myName })}
    </pre>
  )
}

/** Supabase avisa a todos sus oyentes y el binder raíz fija el dueño. */
function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  for (const cb of [...authListeners]) cb('SIGNED_IN', sesionActual)
  bindSessionOwner(id)
}

function filaDeA(id: string, shortId: string, arrived: string | null) {
  return {
    id,
    short_id: shortId,
    status: 'picked_up',
    source: 'restaurant',
    customer_name: 'Ana Arias',
    customer_phone: '999111222',
    delivery_reference: 'Casa verde',
    order_amount: '20.00',
    delivery_fee: '5.00',
    payment_intent: 'pending_cash',
    driver_id: 'drv-a',
    business_id: 'b1',
    created_at: '2026-12-20T00:00:00Z',
    picked_up_at: '2026-12-20T00:10:00Z',
    arrived_at_customer_at: arrived,
    occupancy_slots: 1,
  }
}
const FILAS_A = [filaDeA('o1', 'AAAA2345', null), filaDeA('o2', 'AAAA2346', '2026-12-20T00:15:00Z')]
function detalleDeA() {
  return new Response(
    JSON.stringify({
      data: {
        order: {
          id: 'o2',
          shortId: 'AAAA2346',
          customerName: 'Ana Arias',
          status: 'picked_up',
          arrivedAtCustomerAt: '2026-12-20T00:15:00Z',
          isManual: false,
          paymentIntent: 'pending_cash',
          orderAmount: 20,
          deliveryFee: 5,
          cashAmount: null,
        },
        business: { name: 'Pollería' },
        isPreview: false,
      },
    }),
  )
}
const DE_A = /Ana|AAAA234|Casa verde|Andrés|Alva|drv-a|Rosa|CCCC2345/
const punto = (address: string) => ({
  address,
  reference: null,
  contactName: 'Contacto',
  contactPhone: '999888777',
  lat: null,
  lng: null,
})
/** Una entrega que A ya aceptó: se ve en «Míos», junto a su comida. */
function entregasDeA() {
  return new Response(
    JSON.stringify({
      data: {
        available: [],
        mine: [
          {
            id: 'c1',
            shortId: 'CCCC2345',
            status: 'accepted',
            payer: 'origin',
            transportCollected: true,
            feeAmount: 5,
            paymentMethod: 'cash',
            requesterName: 'Rosa Ramos',
            itemDescription: 'Un sobre',
            isFragile: false,
            driverNote: null,
            acceptDeadline: null,
            acceptedAt: null,
            deliveredAt: null,
            createdAt: '2026-12-20T00:05:00Z',
            origin: punto('Jr. Uno'),
            destination: punto('Jr. Dos'),
          },
        ],
        maxActivePerDriver: 2,
      },
    }),
  )
}

function tarjeta(texto: RegExp): HTMLElement {
  const cards = [...document.querySelectorAll<HTMLElement>('[data-swipe-card]')]
  const card = cards.find((c) => texto.test(c.textContent ?? ''))
  if (!card) throw new Error(`no hay tarjeta ${texto}`)
  return card
}
async function arrastra(card: HTMLElement) {
  fireEvent.pointerDown(card, { clientX: 0, clientY: 0, button: 0 })
  fireEvent.pointerMove(card, { clientX: 300, clientY: 0 })
  fireEvent.pointerUp(card, { clientX: 300, clientY: 0 })
  await act(async () => {})
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  lecturasOrders.length = 0
  lecturasDetalle.length = 0
  posts.length = 0
  authListeners.clear()
  sesionActual = null
  resetSessionScopeForTests()
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('D-005 · de A a B directamente, con el layout real', () => {
  it('bandeja y hoja de A a la vista, lecturas y GPS de A en vuelo: B no ve nada de A y nada sale a su nombre', async () => {
    entra('a')
    render(
      <SessionBoundary>
        <DriverLayout>
          <MotorizadoPage />
          <SondaDelStore />
        </DriverLayout>
      </SessionBoundary>,
    )

    // A, con su bandeja.
    await vi.waitFor(() => expect(lecturasOrders.filter((l) => l.de === 'a')).toHaveLength(1))
    await act(async () => lecturasOrders[0]?.resolve({ data: FILAS_A, error: null }))
    await vi.waitFor(() => expect(lecturasEntregasDeA).toHaveLength(1))
    await act(async () => lecturasEntregasDeA[0]?.resolve(entregasDeA()))
    await vi.waitFor(() => expect(document.body.textContent).toMatch(/Ana Arias/))
    expect(document.body.textContent).toMatch(/Rosa Ramos/)

    // Hoja de cobro de A abierta.
    await arrastra(tarjeta(/AAAA2346|Cobrar/))
    await vi.waitFor(() => expect(lecturasDetalle.length).toBeGreaterThan(0))
    await act(async () => {
      for (const l of lecturasDetalle.splice(0)) l.resolve(detalleDeA())
    })
    await vi.waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('AAAA2346'))

    // En vuelo: una relectura del detalle, una lectura del board y la llegada de A esperando el GPS.
    fireEvent.click(screen.getByRole('button', { name: 'recargar' }))
    await vi.waitFor(() => expect(lecturasDetalle).toHaveLength(1))
    await arrastra(tarjeta(/Llegué a la puerta/))
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const enVueloDeA = lecturasOrders.filter((l) => l.de === 'a').slice(1)
    expect(enVueloDeA.length).toBeGreaterThan(0)
    // El mismo `visibilitychange` relee el tablero de Entregas de A.
    await vi.waitFor(() => expect(lecturasEntregasDeA).toHaveLength(2))

    // Entra B directamente.
    await act(async () => entra('b'))
    expect(document.body.textContent).not.toMatch(DE_A)

    // Responde todo lo de A.
    await act(async () => {
      for (const l of enVueloDeA) l.resolve({ data: FILAS_A, error: null })
      for (const l of lecturasDetalle.splice(0)) l.resolve(detalleDeA())
      lecturasEntregasDeA[1]?.resolve(entregasDeA())
      soltarGps()
    })
    await act(async () => {})

    // Y lo de B.
    await vi.waitFor(() => expect(lecturasOrders.some((l) => l.de === 'b')).toBe(true))
    await act(async () => {
      for (const l of lecturasOrders.filter((l) => l.de === 'b'))
        l.resolve({ data: [], error: null })
    })
    await vi.waitFor(() => expect(document.body.textContent).toMatch(/Beto/))

    expect(document.body.textContent).not.toMatch(DE_A)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(posts).toEqual([])
    expect(peekAll()).toEqual([])
    expect(getOptimistic()).toEqual({})
  })
})
