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
 * confirmado el pago, y prometía una falta que el servidor no pone.
 */

vi.mock('@/hooks/use-queue-lead', () => ({
  useDriverTimers: () => ({ queueLeadMinutes: 5, deliveryLateMinutes: 20, noShowWaitMinutes: 5 }),
}))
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
  it('tarjeta confirmada por sondeo; la hoja que se abre después con props viejas nace confirmada, sin releer, y envía paid_yape', async () => {
    await tarjetaConfirmadaPorSondeo()

    const { onConfirm } = hoja(orden())
    await flush()

    // Ninguna lectura nueva: lo que ya vio la tarjeta basta (una lectura fallida no puede volver a «cobra»).
    expect(lecturas).toHaveLength(1)
    expect(screen.queryByText('Tal cual lo planeado')).toBeNull()
    expect(screen.queryByText('Cambió el método')).toBeNull()
    expect(screen.queryByText(/cobra con el QR/)).toBeNull()
    expect(screen.getByText('El restaurante ya confirmó el pago. No cobres nada.')).toBeTruthy()

    fireEvent.click(confirmar())
    await flush()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith({ paymentReal: 'paid_yape' })
  })

  // `adopt`: la hoja ya está abierta, con su propia lectura en vuelo, cuando la tarjeta confirma por sondeo.
  it.each([
    'atrasada',
    'falla',
  ] as const)('la tarjeta confirma con la hoja ya abierta y la lectura de la hoja %s: la hoja deja de ofrecer cobro y envía paid_yape', async (lectura) => {
    const { onConfirm } = hoja(orden())
    render(<CollectCard detail={detalle(orden())} />)
    // [0] la lectura de la hoja, [1] la de la tarjeta.
    expect(lecturas).toHaveLength(2)
    expect(screen.getByText('Tal cual lo planeado')).toBeTruthy()

    await act(async () => lecturas[1]?.resolve(detalle(confirmada())))
    if (lectura === 'falla') await act(async () => lecturas[0]?.reject(new Error('sin señal')))

    expect(screen.queryByText('Tal cual lo planeado')).toBeNull()
    expect(screen.queryByText('Cambió el método')).toBeNull()
    expect(screen.queryByText(/cobra con el QR/)).toBeNull()
    expect(screen.queryByText(/No pudimos comprobar/)).toBeNull()
    expect(confirmar().hasAttribute('disabled')).toBe(false)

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

/**
 * D-005 (R2, lote D): la comprobación de época solo protegía el almacén compartido; la respuesta de una lectura que
 * salió con A se aplicaba al reducer de una vista aún montada con B, y la hoja continuaba la entrega.
 */
describe('D-005 · una lectura de otra sesión no se aplica ni continúa la entrega', () => {
  it('tarjeta y hoja montadas durante A→B: las lecturas de A que responden después no cambian nada ni envían', async () => {
    const { onConfirm } = hoja(orden())
    const tarjeta = render(<CollectCard detail={detalle(orden())} />).container
    // [0] la lectura de montaje de la hoja, [1] la de la tarjeta.
    expect(lecturas).toHaveLength(2)
    await act(async () => lecturas[0]?.resolve(detalle(orden())))
    expect(screen.getByText('Tal cual lo planeado')).toBeTruthy()

    // A pulsa «Confirmar entrega»: sale la relectura previa al envío [2].
    fireEvent.click(confirmar())
    await flush()
    expect(lecturas).toHaveLength(3)

    // Cambia la cuenta con las dos vistas montadas.
    act(() => {
      bindSessionOwner(null)
      bindSessionOwner('driver-b')
    })
    // Las lecturas de A responden ahora, confirmadas.
    await act(async () => {
      lecturas[1]?.resolve(detalle(confirmada()))
      lecturas[2]?.resolve(detalle(confirmada()))
    })

    expect(onConfirm).not.toHaveBeenCalled()
    expect(tarjeta.textContent).not.toMatch(/No cobres nada/)
    expect(screen.queryByText(/acaba de confirmar/)).toBeNull()
    expect(screen.getByText('Tal cual lo planeado')).toBeTruthy()
    // La hoja no se queda colgada en «Comprobando»: la respuesta descartada cierra su espera.
    expect(confirmar().textContent).not.toMatch(/Comprobando/)
  })
})

describe('D-003 · el aviso del no-show lee la confirmación de la relectura', () => {
  const armar = () =>
    fireEvent.click(screen.getByRole('button', { name: /El cliente no apareció/ }))

  it('props sin confirmar y la relectura confirma: no promete una falta', async () => {
    hoja(orden())
    expect(lecturas).toHaveLength(1)
    await act(async () => lecturas[0]?.resolve(detalle(confirmada())))
    armar()

    expect(screen.queryByText(/le queda una falta/)).toBeNull()
    expect(screen.getByText(/ya está pagado, así que no le queda ninguna falta/)).toBeTruthy()
  })

  it('el prepago manual sin verificar sigue avisando la falta', async () => {
    hoja(orden({ paymentIntent: 'prepaid', isManual: true }))
    await flush()
    armar()
    expect(screen.getByText(/Si lo reportas, al cliente le queda una falta/)).toBeTruthy()
  })
})

/**
 * Revisión ajena del lote D, punto 3: el efecto de props apuntaba la confirmación con la época VIGENTE. Un detalle
 * confirmado leído con A que llega a una vista montada con B se apuntaba como visto por B.
 */
describe('punto 3 · la confirmación de las props se apunta con la época de la lectura', () => {
  it('hoja y tarjeta montadas con B y un detalle confirmado leído con A: no lo apuntan como visto por B', async () => {
    const { isDoorConfirmed } = await import('@/lib/orders/door-confirmations')
    const { markReadEpoch, sessionEpoch } = await import('@/lib/session-scope')
    const leidaConA = markReadEpoch(confirmada(), sessionEpoch())

    bindSessionOwner('driver-b')
    hoja(leidaConA)
    render(<CollectCard detail={detalle(leidaConA)} />)
    await flush()

    expect(isDoorConfirmed('ord-1')).toBe(false)
  })

  it('un detalle confirmado leído en la sesión vigente sí se apunta (control)', async () => {
    const { isDoorConfirmed } = await import('@/lib/orders/door-confirmations')
    const { markReadEpoch, sessionEpoch } = await import('@/lib/session-scope')
    hoja(markReadEpoch(confirmada(), sessionEpoch()))
    await flush()
    expect(isDoorConfirmed('ord-1')).toBe(true)
  })
})
