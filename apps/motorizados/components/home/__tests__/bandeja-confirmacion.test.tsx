// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-002 (R2 de la versión final, lote D): la bandeja recibe `payment_verified_at` y pinta «No cobres nada», pero no
 * apuntaba esa confirmación en la fuente compartida (`door-confirmations`). Un refetch posterior con una fila vieja
 * del mismo pedido devolvía la tarjeta y el gesto a «Cobrar», y la hoja de cobro abierta con el detalle de la caché
 * (sin la confirmación) y una relectura fallida volvía a ofrecer el cobro con el QR.
 *
 * Verificación de cierre de Codex: fila confirmada y después fila vieja → tarjeta y gesto siguen sin cobrar; la hoja
 * con detalle viejo y relectura fallida mantiene `paid_yape`, sin ofrecer cobro.
 */

type Fila = Record<string, unknown>
let filas: Fila[] = []
const porDefecto = async () => ({ data: filas, error: null })
let limite: () => Promise<{ data: Fila[]; error: null }> = porDefecto

const canal = { on: () => canal, subscribe: () => canal }
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'driver-a' } } } }) },
    from: (tabla: string) =>
      tabla === 'orders'
        ? {
            select: () => ({
              order: () => ({ limit: () => limite() }),
            }),
          }
        : {
            select: () => ({
              maybeSingle: async () => ({ data: { id: 'drv-a', full_name: 'A' } }),
            }),
          },
    rpc: async () => ({ data: [] }),
    channel: () => canal,
    removeChannel: async () => {},
  }),
}))

const detalleViejo = {
  order: {
    id: 'ord-1',
    shortId: 'ABCD2345',
    status: 'picked_up',
    source: 'web',
    paymentIntent: 'pending_yape',
    isManual: false,
    orderAmount: 20,
    deliveryFee: 5,
    cashAmount: null,
    yapeAmount: null,
    clientPaysWith: null,
    changeToGive: null,
    hasPaymentProof: false,
    paymentProofStatus: null,
    // El detalle de la caché es de antes de la confirmación.
    paymentVerifiedAt: null,
    arrivedAtCustomerAt: '2026-12-20T00:15:00Z',
    deliveryCoordinatesLat: -9.1,
    deliveryCoordinatesLng: -78.1,
    customerName: 'Ana',
  },
  business: { name: 'Pollería', yapeNumber: '999888777', paymentQrs: [] },
}
const fetchOrderDetail = vi.fn((_id: string, opts: { fresh?: boolean } = {}) =>
  opts.fresh ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(detalleViejo),
)
vi.mock('@/lib/orders/detail-cache', () => ({
  fetchOrderDetail: (id: string, opts?: { fresh?: boolean }) => fetchOrderDetail(id, opts),
  invalidateOrderDetail: vi.fn(),
}))
const postTransition = vi.fn(async (..._a: unknown[]) => 'ok' as const)
vi.mock('@/lib/transitions', () => ({
  postTransition: (...a: unknown[]) => postTransition(...a),
  flushQueue: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/hooks/use-team', () => ({
  useTeam: () => ({ receivedRequests: [] }),
  getTransferRemaining: () => null,
}))
vi.mock('@/hooks/use-queue-lead', () => ({
  useDriverTimers: () => ({ queueLeadMinutes: 5, deliveryLateMinutes: 20 }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => () => {} }))
vi.mock('@/components/driver-toast', () => ({ notifyDriverSuccess: vi.fn() }))
vi.mock('@/components/order/payment-proof-viewer', () => ({ PaymentProofViewer: () => null }))

// La pista animada del gesto pregunta por el movimiento reducido: sin animación.
window.matchMedia = ((q: string) => ({
  matches: true,
  media: q,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { resetDoorConfirmationsForTests } = await import('@/lib/orders/door-confirmations')
const { useDriverOrders } = await import('@/hooks/use-driver-orders')
const { MineTab } = await import('../mine-tab')
const { MineSheets } = await import('../mine-sheets')

const NOW = Date.parse('2026-12-20T00:20:00Z')

function fila(over: Fila = {}): Fila {
  return {
    id: 'ord-1',
    short_id: 'ABCD2345',
    status: 'picked_up',
    source: 'web',
    customer_name: 'Ana',
    customer_phone: null,
    delivery_address: 'Jr. Lima 1',
    delivery_reference: null,
    order_amount: '20',
    delivery_fee: '5',
    payment_intent: 'pending_yape',
    payment_verified_at: null,
    client_pays_with: null,
    change_to_give: null,
    cash_amount: null,
    yape_amount: null,
    driver_id: 'drv-a',
    business_id: 'b1',
    created_at: '2026-12-20T00:00:00Z',
    picked_up_at: '2026-12-20T00:10:00Z',
    arrived_at_customer_at: '2026-12-20T00:15:00Z',
    estimated_ready_at: null,
    ...over,
  }
}

let refetchBoard: () => Promise<void> = async () => {}
function Bandeja() {
  const board = useDriverOrders(NOW)
  useEffect(() => {
    refetchBoard = board.refetch
  })
  return (
    <MineTab
      mine={board.mine}
      loading={board.loading}
      now={NOW}
      onChanged={board.refetch}
      courier={[]}
      onCourierChanged={() => {}}
    />
  )
}

const CIFRA = /S\/\s?\d/
/** El verbo del gesto de la tarjeta: el texto que se revela al arrastrar. */
const verboDelGesto = (el: HTMLElement) =>
  el.querySelector('[data-swipe-card] > span[aria-hidden] > span:last-child')?.textContent

beforeEach(() => {
  filas = []
  limite = porDefecto
  postTransition.mockClear()
  fetchOrderDetail.mockClear()
  bindSessionOwner('driver-a')
})
afterEach(() => {
  cleanup()
  resetDoorConfirmationsForTests()
  resetSessionScopeForTests()
  localStorage.clear()
})

describe('D-002 · la confirmación que vio la bandeja no se pierde', () => {
  /** El board ve primero la fila confirmada y después le llega una vieja (sin la confirmación) del mismo pedido. */
  async function confirmadaYLuegoVieja() {
    filas = [fila({ payment_verified_at: '2026-12-20T00:18:00Z' })]
    const bandeja = render(<Bandeja />)
    await waitFor(() => expect(bandeja.container.textContent).toMatch(/no cobres nada/i))
    expect(verboDelGesto(bandeja.container)).toBe('Entregar')

    filas = [fila({ payment_verified_at: null })]
    await act(() => refetchBoard())
    return bandeja
  }

  it('fila confirmada y después una fila vieja: tarjeta y gesto siguen sin cobrar', async () => {
    const bandeja = await confirmadaYLuegoVieja()

    expect(bandeja.container.textContent).toMatch(/no cobres nada/i)
    expect(bandeja.container.textContent).not.toMatch(CIFRA)
    expect(verboDelGesto(bandeja.container)).toBe('Entregar')
  })

  it('después, la hoja con el detalle viejo de la caché y la relectura fallida no ofrece cobro y envía paid_yape', async () => {
    await confirmadaYLuegoVieja()

    // 3. La hoja de cobro se abre con el detalle de la caché (viejo) y su relectura falla.
    render(
      <MineSheets
        target={{ orderId: 'ord-1', intent: 'cobrar' }}
        now={NOW}
        onClose={vi.fn()}
        onChanged={async () => {}}
      />,
    )
    const dialogo = await screen.findByRole('dialog')
    await act(async () => {})
    expect(dialogo.textContent).toMatch(/El restaurante ya confirmó el pago\. No cobres nada\./)
    expect(dialogo.textContent).not.toMatch(/cobra con el QR/)
    expect(dialogo.textContent).not.toMatch(/No pudimos comprobar/)
    expect(screen.queryByText('Tal cual lo planeado')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Confirmar entrega/ }))
    await waitFor(() => expect(postTransition).toHaveBeenCalledTimes(1))
    expect(postTransition).toHaveBeenCalledWith(
      'ord-1',
      'deliver',
      { paymentReal: 'paid_yape' },
      { shortId: 'ABCD2345' },
    )
  })

  it('un manual con fecha de verificación no se apunta como confirmado (control)', async () => {
    filas = [fila({ source: 'business_manual', payment_verified_at: '2026-12-20T00:18:00Z' })]
    const bandeja = render(<Bandeja />)
    await waitFor(() => expect(verboDelGesto(bandeja.container)).toBe('Cobrar'))
    const { isDoorConfirmed } = await import('@/lib/orders/door-confirmations')
    expect(isDoorConfirmed('ord-1')).toBe(false)
  })

  it('una lectura del board que salió en la sesión anterior no apunta la confirmación en la nueva', async () => {
    const { isDoorConfirmed } = await import('@/lib/orders/door-confirmations')
    filas = [fila()]
    render(<Bandeja />)
    await waitFor(() => expect(verboDelGesto(document.body)).toBe('Cobrar'))

    // La lectura sale con la sesión de A y responde (confirmada) cuando ya es otra sesión.
    let responder: (v: { data: Fila[]; error: null }) => void = () => {}
    limite = () =>
      new Promise((r) => {
        responder = r
      })
    const enVuelo = refetchBoard()
    act(() => bindSessionOwner(null))
    act(() => bindSessionOwner('driver-b'))
    await act(async () => {
      responder({ data: [fila({ payment_verified_at: '2026-12-20T00:18:00Z' })], error: null })
      await enVuelo
    })

    expect(isDoorConfirmed('ord-1')).toBe(false)
  })
})
