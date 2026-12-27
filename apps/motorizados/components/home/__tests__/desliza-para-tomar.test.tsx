// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Hallazgo 4 de la revisión de uso (2026-12-26): nada decía que el pedido se toma deslizando. Cada tarjeta de «En
 * espera» que se puede tomar lo lleva escrito al pie; la bloqueada no cede al dedo y sigue diciendo por qué.
 */

window.matchMedia = ((q: string) => ({
  matches: true,
  media: q,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia

vi.mock('@/lib/transitions', () => ({ postTransition: vi.fn(), flushQueue: vi.fn() }))
vi.mock('@/lib/orders/advance', () => ({ advanceOrder: vi.fn() }))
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

const { AvailableTab } = await import('../available-tab')
const { MineTab } = await import('../mine-tab')

const TEXTO = 'Desliza → para tomar'
const NOW = Date.parse('2026-12-20T00:20:00Z')

function pedido(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    short_id: `${id}2345`,
    status: 'waiting_driver',
    source: 'web',
    customer_name: 'Ana',
    driver_id: null,
    created_at: '2026-12-20T00:18:00Z',
    order_amount: 20,
    delivery_fee: 5,
    payment_intent: 'pending_cash',
    estimated_ready_at: '2026-12-20T00:28:00Z',
    urgent_since: null,
    business: { name: 'Pollería', accent_color: 'f97316' },
    ...over,
  } as never
}

function entrega(over: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    shortId: 'CCCC2345',
    status: 'pending',
    payer: 'origin',
    transportCollected: true,
    feeAmount: 5,
    paymentMethod: 'cash',
    requesterName: 'Rosa',
    itemDescription: 'Un sobre',
    isFragile: false,
    driverNote: null,
    acceptDeadline: '2026-12-20T00:30:00Z',
    acceptedAt: null,
    deliveredAt: null,
    origin: { referenceText: 'Jr. Uno', name: 'Rosa' },
    destination: { referenceText: 'Jr. Dos', name: 'Luis' },
    ...over,
  } as never
}

function enEspera(over: { mySlots?: number; courierBlockedReason?: string } = {}) {
  return render(
    <AvailableTab
      available={[pedido('AAAA'), pedido('BBBB')]}
      upcoming={[]}
      mySlots={0}
      hasOverdueAvailable={false}
      lastSyncOk
      loading={false}
      now={NOW}
      onTaken={() => {}}
      courier={[entrega()]}
      onCourierChanged={() => {}}
      {...over}
    />,
  )
}

afterEach(cleanup)

describe('«En espera» dice cómo se toma', () => {
  it('cada tarjeta que cede al dedo, comida o entrega, lleva la línea al pie', () => {
    const { container } = enEspera()
    const tarjetas = [...container.querySelectorAll('[data-swipe-card]')]
    expect(tarjetas).toHaveLength(3)
    for (const tarjeta of tarjetas) {
      const lineas = [...tarjeta.querySelectorAll('p')].filter((p) => p.textContent === TEXTO)
      expect(lineas).toHaveLength(1)
      // Al pie: es lo último de la tarjeta.
      expect(lineas[0]?.nextElementSibling).toBeNull()
    }
  })

  it('la tarjeta bloqueada no promete un gesto que no cede: sigue con su motivo', () => {
    const { container } = enEspera({ mySlots: 3, courierBlockedReason: 'Ya tienes 2 entregas' })
    expect(container.querySelector('[data-swipe-card]')).toBeNull()
    expect(screen.queryByText(TEXTO)).toBeNull()
    expect(screen.getAllByText('Mochila llena 3/3')).toHaveLength(2)
    expect(screen.getByText('Ya tienes 2 entregas')).toBeTruthy()
  })

  it('en «Míos» no se añade nada', () => {
    const { container } = render(
      <MineTab
        mine={[pedido('AAAA', { status: 'heading_to_restaurant', driver_id: 'drv-a' })]}
        loading={false}
        now={NOW}
        onChanged={async () => {}}
        courier={[entrega({ status: 'accepted', acceptedAt: '2026-12-20T00:10:00Z' })]}
        onCourierChanged={() => {}}
      />,
    )
    expect(container.querySelectorAll('[data-swipe-card]')).toHaveLength(2)
    expect(screen.queryByText(/Desliza/)).toBeNull()
  })
})
