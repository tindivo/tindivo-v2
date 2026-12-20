// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchOrderDetail } from '@/lib/orders/detail-cache'
import { resetDoorConfirmationsForTests } from '@/lib/orders/door-confirmations'
import { bindSessionOwner, resetSessionScopeForTests } from '@/lib/session-scope'
import type { OrderDetailResponse } from '@/lib/types'
import { CollectCard } from '../collect-card'
import { DeliverSheet } from '../deliver-sheet'

/**
 * D-002 y D-003 (R1 de la versión final, lote D).
 *
 * D-002: la tarjeta de cobro y la hoja de entrega tenían cada una su `useDoorPayment`. Si la tarjeta veía la
 * confirmación del negocio por su sondeo, la hoja nacía en «cobra» con las props viejas y, si su lectura fallaba,
 * recomendaba cobrar con el QR. La confirmación se comparte por pedido y sesión, y no vuelve atrás.
 *
 * D-003: el aviso del no-show leía `order.paymentVerifiedAt` de las props viejas aunque la relectura ya hubiera
 * confirmado el pago, y prometía un strike que el servidor no pone.
 */

vi.mock('@/lib/orders/detail-cache', () => ({ fetchOrderDetail: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }))
vi.mock('../payment-proof-viewer', () => ({ PaymentProofViewer: () => null }))
const fetchMock = vi.mocked(fetchOrderDetail)

type Order = OrderDetailResponse['order']

function orden(over: Partial<Order> = {}): Order {
  return {
    id: 'ord-1',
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
    ...over,
  } as unknown as Order
}
const confirmada = () => orden({ paymentVerifiedAt: '2026-11-27T20:00:00Z' })
const detalle = (order: Order) =>
  ({
    order,
    business: { name: 'Pollería', yapeNumber: '999888777', paymentQrs: [] },
  }) as unknown as OrderDetailResponse

type Diferido = {
  resolve: (v: OrderDetailResponse) => void
  reject: (e: unknown) => void
}
let lecturas: Diferido[] = []

beforeEach(() => {
  lecturas = []
  bindSessionOwner('driver-a')
  fetchMock.mockImplementation(
    () =>
      new Promise<OrderDetailResponse>((resolve, reject) => {
        lecturas.push({ resolve, reject })
      }),
  )
})
afterEach(() => {
  cleanup()
  fetchMock.mockReset()
  resetDoorConfirmationsForTests()
  resetSessionScopeForTests()
})

const flush = () => act(async () => {})
const confirmar = () => screen.getByRole('button', { name: /Confirmar entrega|Comprobando/ })

function hoja(order: Order) {
  const onConfirm = vi.fn()
  render(
    <DeliverSheet
      detail={detalle(order)}
      busy={false}
      onConfirm={onConfirm}
      onNoShow={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  return { onConfirm }
}

async function tarjetaConfirmadaPorSondeo() {
  const tarjeta = render(<CollectCard detail={detalle(orden())} />)
  expect(lecturas).toHaveLength(1)
  await act(async () => lecturas[0]?.resolve(detalle(confirmada())))
  expect(screen.getByText('El restaurante ya confirmó el pago. No cobres nada.')).toBeTruthy()
  // La hoja reemplaza a la tarjeta en pantalla; el detalle padre sigue viejo.
  tarjeta.unmount()
}

describe('D-002 · la confirmación de la tarjeta la hereda la hoja', () => {
  it.each([
    'falla',
    'atrasada',
  ] as const)('tarjeta confirmada por sondeo; la hoja con props viejas y la lectura %s no ofrece cobro y envía paid_yape', async (lectura) => {
    await tarjetaConfirmadaPorSondeo()

    const { onConfirm } = hoja(orden())
    const ultima = lecturas.at(-1)
    if (lectura === 'falla' && lecturas.length > 1) {
      await act(async () => ultima?.reject(new Error('sin señal')))
    }
    await flush()

    expect(screen.queryByText('Tal cual lo planeado')).toBeNull()
    expect(screen.queryByText('Cambió el método')).toBeNull()
    expect(screen.queryByText(/cobra con el QR/)).toBeNull()
    expect(screen.getByText('El restaurante ya confirmó el pago. No cobres nada.')).toBeTruthy()

    fireEvent.click(confirmar())
    await flush()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith({ paymentReal: 'paid_yape' })
  })

  it('la confirmación es de la sesión: otra sesión vuelve a leer y no la hereda', async () => {
    await tarjetaConfirmadaPorSondeo()

    bindSessionOwner(null)
    bindSessionOwner('driver-b')
    hoja(orden())
    await flush()

    expect(screen.getByText('Tal cual lo planeado')).toBeTruthy()
  })

  it('una lectura que salió en la sesión anterior y responde después no confirma en la nueva', async () => {
    const tarjeta = render(<CollectCard detail={detalle(orden())} />)
    expect(lecturas).toHaveLength(1)

    bindSessionOwner(null)
    bindSessionOwner('driver-a')
    await act(async () => lecturas[0]?.resolve(detalle(confirmada())))
    tarjeta.unmount()

    hoja(orden())
    await flush()
    expect(screen.getByText('Tal cual lo planeado')).toBeTruthy()
  })
})

describe('D-003 · el aviso del no-show lee la confirmación de la relectura', () => {
  const armar = () =>
    fireEvent.click(screen.getByRole('button', { name: /El cliente no apareció/ }))

  it('props sin confirmar y la relectura confirma: no promete un strike', async () => {
    hoja(orden())
    expect(lecturas).toHaveLength(1)
    await act(async () => lecturas[0]?.resolve(detalle(confirmada())))
    armar()

    expect(screen.queryByText(/genera un strike/)).toBeNull()
    expect(screen.getByText(/ya está pagado, así que no le queda ninguna falta/)).toBeTruthy()
  })

  it('el prepago manual sin verificar sigue avisando el strike', async () => {
    hoja(orden({ paymentIntent: 'prepaid', isManual: true }))
    await flush()
    armar()
    expect(screen.getByText(/Reportar genera un strike al cliente/)).toBeTruthy()
  })
})
