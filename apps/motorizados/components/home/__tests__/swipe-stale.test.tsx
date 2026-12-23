// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApiHttpError } from '@tindivo/api-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Segunda pasada de la revisión ajena del lote D, punto 1: los gestos trataban `'stale'` como un éxito. Con la sesión
 * cambiada mientras se enviaba, «Tomar» pintaba «Es tuyo» y refrescaba la bandeja, y los pasos de «Míos» dejaban el
 * visto de hecho, aunque no se hubiera enviado nada o el servidor lo hubiera rechazado. Con `'stale'` el gesto vuelve
 * a su sitio sin pintar nada.
 */

// jsdom no trae PointerEvent: sin él, el arrastre no lleva coordenadas.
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

const postTransition = vi.fn(async (..._a: unknown[]) => 'stale' as const)
vi.mock('@/lib/transitions', () => ({
  postTransition: (...a: unknown[]) => postTransition(...a),
  flushQueue: vi.fn(),
}))
const advanceOrder = vi.fn(async (..._a: unknown[]) => 'stale' as const)
vi.mock('@/lib/orders/advance', () => ({
  advanceOrder: (...a: unknown[]) => advanceOrder(...a),
}))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => () => {} }))
vi.mock('@/lib/orders/detail-cache', () => ({
  fetchOrderDetail: vi.fn(() => new Promise(() => {})),
  invalidateOrderDetail: vi.fn(),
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
vi.mock('@/components/driver-toast', () => ({ notifyDriverSuccess: vi.fn() }))

const { SwipeToTake } = await import('../swipe-to-take')
const { MineTab } = await import('../mine-tab')

/** Arrastra la tarjeta hasta el final, a la derecha, y la suelta. */
async function arrastraALaDerecha(container: HTMLElement) {
  const card = container.querySelector('[data-swipe-card]') as HTMLElement
  fireEvent.pointerDown(card, { clientX: 0, clientY: 0, button: 0 })
  fireEvent.pointerMove(card, { clientX: 300, clientY: 0 })
  fireEvent.pointerUp(card, { clientX: 300, clientY: 0 })
  await act(async () => {})
}
const visto = (container: HTMLElement) =>
  container.querySelector('[data-swipe-card] > span[aria-hidden].pointer-events-none')

beforeEach(() => {
  postTransition.mockClear()
  advanceOrder.mockClear()
})
afterEach(() => {
  cleanup()
})

describe('punto 1 · con «stale» ningún gesto pinta éxito', () => {
  it('Tomar: no dice «Es tuyo» ni refresca la bandeja', async () => {
    const onTaken = vi.fn()
    const { container } = render(
      <SwipeToTake orderId="o1" onTaken={onTaken}>
        <div>tarjeta</div>
      </SwipeToTake>,
    )
    await arrastraALaDerecha(container)
    expect(postTransition).toHaveBeenCalledWith('o1', 'take')

    expect(screen.queryByText('Es tuyo')).toBeNull()
    await act(() => new Promise((r) => setTimeout(r, 600)))
    expect(onTaken).not.toHaveBeenCalled()
    expect(screen.queryByText('Es tuyo')).toBeNull()
  })

  it('Tomar con «ok» sí dice «Es tuyo» y refresca (control)', async () => {
    postTransition.mockResolvedValueOnce('ok' as never)
    const onTaken = vi.fn()
    const { container } = render(
      <SwipeToTake orderId="o1" onTaken={onTaken}>
        <div>tarjeta</div>
      </SwipeToTake>,
    )
    await arrastraALaDerecha(container)
    expect(screen.getByText('Es tuyo')).toBeTruthy()
    await act(() => new Promise((r) => setTimeout(r, 600)))
    expect(onTaken).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Llegué al local', 'arrived', { status: 'heading_to_restaurant' }],
    ['Ya recogí', 'pickup', { status: 'waiting_at_restaurant' }],
    ['Llegué a la puerta', 'arrived_customer', { status: 'picked_up' }],
  ] as const)('«Míos», %s: el gesto no se queda con el visto de hecho', async (_verbo, accion, estado) => {
    const { container } = render(
      <MineTab
        mine={[
          {
            id: 'o1',
            short_id: 'ABCD2345',
            driver_id: 'drv-a',
            created_at: '2026-12-20T00:00:00Z',
            order_amount: 20,
            delivery_fee: 5,
            payment_intent: 'pending_cash',
            estimated_ready_at: null,
            ready_early_used: null,
            arrived_at_customer_at: null,
            business: { name: 'Pollería', accent_color: 'f97316' },
            ...estado,
          } as never,
        ]}
        loading={false}
        now={Date.parse('2026-12-20T00:20:00Z')}
        onChanged={async () => {}}
        courier={[]}
        onCourierChanged={() => {}}
      />,
    )
    await arrastraALaDerecha(container)
    expect(advanceOrder).toHaveBeenCalledWith(
      'o1',
      accion,
      expect.anything(),
      ...(accion === 'arrived' ? [] : [expect.anything()]),
    )

    expect(visto(container)).toBeNull()
    // Tampoco reaparece con los temporizadores del visto.
    await act(() => new Promise((r) => setTimeout(r, 100)))
    expect(visto(container)).toBeNull()
  })

  it('«Míos» con «ok» sí deja el visto (control)', async () => {
    advanceOrder.mockResolvedValueOnce('ok' as never)
    const { container } = render(
      <MineTab
        mine={[
          {
            id: 'o1',
            short_id: 'ABCD2345',
            status: 'heading_to_restaurant',
            driver_id: 'drv-a',
            created_at: '2026-12-20T00:00:00Z',
            order_amount: 20,
            delivery_fee: 5,
            payment_intent: 'pending_cash',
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
    await arrastraALaDerecha(container)
    expect(visto(container)).not.toBeNull()
  })
})

describe('CAX-D-011 · el gesto que falla dice solo lo que se sabe', () => {
  it.each([
    ['sin red', new TypeError('Failed to fetch'), 'Sin conexión · vuelve a intentar'],
    [
      'un 502 en HTML',
      new ApiHttpError('/driver/orders/o1/transition', 502),
      'El servidor no responde bien · vuelve a intentar',
    ],
  ])('Tomar con %s', async (_caso, error, texto) => {
    postTransition.mockRejectedValueOnce(error)
    const { container } = render(
      <SwipeToTake orderId="o1" onTaken={vi.fn()}>
        <div>tarjeta</div>
      </SwipeToTake>,
    )
    await arrastraALaDerecha(container)
    expect(screen.getByText(texto)).toBeTruthy()
  })
})
