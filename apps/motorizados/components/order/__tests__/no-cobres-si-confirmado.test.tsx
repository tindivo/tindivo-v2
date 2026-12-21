// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrderCard } from '@/components/home/order-card'
import { boardDeliverVerb } from '@/lib/orders/card-view-model'
import { fetchOrderDetail } from '@/lib/orders/detail-cache'
import { resetDoorConfirmationsForTests } from '@/lib/orders/door-confirmations'
import { bindSessionOwner, resetSessionScopeForTests } from '@/lib/session-scope'
import type { CardOrder, OrderDetailResponse } from '@/lib/types'
import { CollectCard } from '../collect-card'
import { PickupSheet } from '../pickup-sheet'
import { StatusHero } from '../status-hero'

/**
 * Revisión ajena de la R1 (lote D), IMPORTANTE: además de la tarjeta de cobro y la hoja de entrega, el hero del
 * pedido, la hoja de recogida y la tarjeta de la bandeja mandaban cobrar un pago único que el negocio ya había
 * confirmado («Cobrar al entregar S/ 25.00», «Cobras al entregar», la cifra en la bandeja). Todas leen ahora la misma
 * fuente: `doorPayment` del pedido más lo ya visto confirmado en la sesión (`door-confirmations`).
 */

vi.mock('@/lib/orders/detail-cache', () => ({ fetchOrderDetail: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }))
vi.mock('../payment-proof-viewer', () => ({ PaymentProofViewer: () => null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/hooks/use-queue-lead', () => ({
  useDriverTimers: () => ({ queueLeadMinutes: 5, deliveryLateMinutes: 20 }),
}))
vi.mock('@/hooks/use-team', () => ({ getTransferRemaining: () => null }))
const fetchMock = vi.mocked(fetchOrderDetail)

type Order = OrderDetailResponse['order']

function orden(over: Partial<Order> = {}): Order {
  return {
    id: 'ord-1',
    shortId: 'ABCD2345',
    status: 'picked_up',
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
    paymentVerifiedAt: null,
    customerName: 'Ana',
    estimatedReadyAt: null,
    readyEarlyUsed: false,
    ...over,
  } as unknown as Order
}
const detalle = (order: Order) =>
  ({
    order,
    business: { name: 'Pollería', yapeNumber: '999888777', paymentQrs: [] },
  }) as unknown as OrderDetailResponse

function deBandeja(over: Partial<CardOrder> = {}): CardOrder {
  return {
    id: 'ord-1',
    short_id: 'ABCD2345',
    status: 'picked_up',
    source: 'web',
    created_at: '2026-12-20T00:00:00Z',
    customer_name: 'Ana',
    customer_phone: null,
    delivery_address: 'Jr. Lima 1',
    delivery_reference: null,
    order_amount: 20,
    delivery_fee: 5,
    payment_intent: 'pending_yape',
    payment_verified_at: null,
    change_to_give: null,
    client_pays_with: null,
    cash_amount: null,
    yape_amount: null,
    estimated_ready_at: null,
    picked_up_at: '2026-12-20T00:10:00Z',
    arrived_at_customer_at: null,
    business: { name: 'Pollería', accent_color: 'f97316' },
    ...over,
  } as unknown as CardOrder
}

const NOW = Date.parse('2026-12-20T00:20:00Z')
let lecturas: { resolve: (v: OrderDetailResponse) => void }[] = []

beforeEach(() => {
  lecturas = []
  bindSessionOwner('driver-a')
  fetchMock.mockImplementation(
    () =>
      new Promise<OrderDetailResponse>((resolve) => {
        lecturas.push({ resolve })
      }),
  )
})
afterEach(() => {
  cleanup()
  fetchMock.mockReset()
  resetDoorConfirmationsForTests()
  resetSessionScopeForTests()
})

const MANDA_COBRAR = /cobrar al entregar|cobras al entregar|cobra con|cobrar con|cóbrale/i
const CIFRA = /S\/\s?\d/

function superficies(order: Order, fila: CardOrder) {
  return {
    hero: render(<StatusHero detail={detalle(order)} />).container,
    recogida: render(
      <PickupSheet
        detail={detalle({ ...order, status: 'waiting_at_restaurant' } as Order)}
        now={NOW}
        busy={false}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    ).baseElement,
    bandeja: render(<OrderCard order={fila} now={NOW} variant="mine" />).container,
  }
}

function sinOrdenDeCobro(nombre: string, el: HTMLElement) {
  const texto = el.textContent ?? ''
  expect(texto, nombre).toMatch(/no cobres nada/i)
  expect(texto, nombre).not.toMatch(MANDA_COBRAR)
  expect(texto, nombre).not.toMatch(CIFRA)
}

describe('pago único confirmado: ninguna superficie del motorizado manda cobrar', () => {
  it('con las props confirmadas: hero, hoja de recogida y bandeja dicen «No cobres nada» sin cifra', () => {
    const s = superficies(
      orden({ paymentVerifiedAt: '2026-12-20T00:15:00Z' }),
      deBandeja({ payment_verified_at: '2026-12-20T00:15:00Z' }),
    )
    sinOrdenDeCobro('hero', s.hero)
    // La hoja de recogida es un diálogo: se mira solo el suyo.
    const dialogo = s.recogida.querySelector('[role="dialog"]') as HTMLElement
    sinOrdenDeCobro('recogida', dialogo)
    sinOrdenDeCobro('bandeja', s.bandeja)
    expect(
      boardDeliverVerb(deBandeja({ payment_verified_at: '2026-12-20T00:15:00Z' }), false),
    ).toBe('Entregar')
  })

  it('con la confirmación que llega solo por el sondeo de la tarjeta: las demás dejan de mandar cobrar', async () => {
    const tarjeta = render(<CollectCard detail={detalle(orden())} />).container
    const s = superficies(orden(), deBandeja())
    // Antes de la confirmación, el hero sí manda cobrar con la cifra (control).
    expect(s.hero.textContent).toMatch(CIFRA)

    await act(async () => lecturas[0]?.resolve(detalle(orden({ paymentVerifiedAt: 'x' }))))

    sinOrdenDeCobro('tarjeta', tarjeta)
    sinOrdenDeCobro('hero', s.hero)
    sinOrdenDeCobro('recogida', s.recogida.querySelector('[role="dialog"]') as HTMLElement)
    sinOrdenDeCobro('bandeja', s.bandeja)
    expect(boardDeliverVerb(deBandeja(), true)).toBe('Entregar')
  })

  it('sin confirmar, siguen mandando cobrar (control) y el gesto dice «Cobrar»', () => {
    const s = superficies(orden(), deBandeja())
    expect(s.hero.textContent).toMatch(/Cobrar al entregar/)
    expect(s.hero.textContent).toMatch(CIFRA)
    expect(boardDeliverVerb(deBandeja(), false)).toBe('Cobrar')
  })

  it('un manual con fecha de verificación no se da por confirmado (el pago único no es suyo)', () => {
    expect(
      boardDeliverVerb(
        deBandeja({ source: 'business_manual', payment_verified_at: '2026-12-20T00:15:00Z' }),
        true,
      ),
    ).toBe('Cobrar')
  })
})

describe('punto 3 · useKnownDoorPayment apunta con la época de la lectura', () => {
  it('el hero montado con B y un detalle confirmado leído con A: no lo apunta como visto por B', async () => {
    const { isDoorConfirmed } = await import('@/lib/orders/door-confirmations')
    const { markReadEpoch, sessionEpoch } = await import('@/lib/session-scope')
    const leidaConA = markReadEpoch(
      orden({ paymentVerifiedAt: '2026-12-20T00:15:00Z' }),
      sessionEpoch(),
    )

    bindSessionOwner('driver-b')
    render(<StatusHero detail={detalle(leidaConA)} />)
    await act(async () => {})

    expect(isDoorConfirmed('ord-1')).toBe(false)
  })

  it('el hero montado con A tras cambiar de sesión con el mismo detalle sin etiquetar: tampoco (época de la vista)', async () => {
    const { isDoorConfirmed } = await import('@/lib/orders/door-confirmations')
    const sinConfirmar = orden()
    const hero = render(<StatusHero detail={detalle(sinConfirmar)} />)
    bindSessionOwner('driver-b')
    // Llegan props confirmadas (sin etiqueta de lectura) a la vista montada con A.
    hero.rerender(
      <StatusHero detail={detalle(orden({ paymentVerifiedAt: '2026-12-20T00:15:00Z' }))} />,
    )
    await act(async () => {})

    expect(isDoorConfirmed('ord-1')).toBe(false)
  })
})
