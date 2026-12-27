// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-005, R3: `sendStep` devuelve `'stale'` cuando la sesión ya no es la del toque. Los gestos de Tindivo Entregas no
 * lo celebran: ni «Es tuya» ni «Entregada», ni el visto de «Ya recogí», ni se refresca la bandeja de otra cuenta.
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

const sendStep = vi.fn(async (..._a: unknown[]): Promise<'ok' | 'stale'> => 'stale')
vi.mock('../courier-steps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../courier-steps')>()),
  sendStep: (...a: unknown[]) => sendStep(...a),
}))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => () => {} }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

const { CourierAvailableItem, CourierMineItem } = await import('../courier-section')

const punto = (address: string) => ({
  address,
  reference: null,
  contactName: 'Contacto',
  contactPhone: '999888777',
  lat: null,
  lng: null,
})
function entrega(extra: Record<string, unknown>) {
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
    acceptDeadline: null,
    acceptedAt: null,
    deliveredAt: null,
    origin: punto('Jr. Uno'),
    destination: punto('Jr. Dos'),
    ...extra,
  } as never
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

beforeEach(() => {
  sendStep.mockClear()
})
afterEach(() => {
  cleanup()
})

describe('D-005 · un paso de Entregas «stale» no se celebra', () => {
  it('Aceptar: no dice «Es tuya» ni refresca la bandeja', async () => {
    const onChanged = vi.fn()
    const { container } = render(
      <CourierAvailableItem order={entrega({ status: 'pending' })} onChanged={onChanged} />,
    )
    await arrastraALaDerecha(container)
    expect(sendStep).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }), { step: 'accept' })
    await act(() => new Promise((r) => setTimeout(r, 600)))
    expect(screen.queryByText('Es tuya')).toBeNull()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('Ya recogí (sin cobro): no se queda el visto ni se refresca', async () => {
    const onChanged = vi.fn()
    const { container } = render(
      <CourierMineItem order={entrega({ status: 'accepted' })} onChanged={onChanged} />,
    )
    await arrastraALaDerecha(container)
    expect(sendStep).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }), {
      step: 'pick_up',
    })
    await act(() => new Promise((r) => setTimeout(r, 100)))
    expect(visto(container)).toBeNull()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('Entregado (sin cobro): no dice «Entregada» ni refresca', async () => {
    const onChanged = vi.fn()
    const { container } = render(
      <CourierMineItem order={entrega({ status: 'picked_up' })} onChanged={onChanged} />,
    )
    await arrastraALaDerecha(container)
    expect(sendStep).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }), {
      step: 'deliver',
    })
    await act(() => new Promise((r) => setTimeout(r, 600)))
    expect(screen.queryByText('Entregada')).toBeNull()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('Aceptar con «ok» sí dice «Es tuya» y refresca (control)', async () => {
    sendStep.mockResolvedValueOnce('ok')
    const onChanged = vi.fn()
    const { container } = render(
      <CourierAvailableItem order={entrega({ status: 'pending' })} onChanged={onChanged} />,
    )
    await arrastraALaDerecha(container)
    expect(screen.getByText('Es tuya')).toBeTruthy()
    await act(() => new Promise((r) => setTimeout(r, 600)))
    expect(onChanged).toHaveBeenCalledTimes(1)
  })
})
