// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchOrderDetail } from '@/lib/orders/detail-cache'
import { resetDoorConfirmationsForTests } from '@/lib/orders/door-confirmations'
import type { OrderDetailResponse } from '@/lib/types'
import { DeliverSheet } from '../deliver-sheet'

vi.mock('@/hooks/use-queue-lead', () => ({
  useDriverTimers: () => ({ queueLeadMinutes: 5, deliveryLateMinutes: 20, noShowWaitMinutes: 5 }),
}))
vi.mock('@/lib/orders/detail-cache', () => ({ fetchOrderDetail: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }))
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
    business: { name: 'Pollería', yapeNumber: null, paymentQrs: [] },
  }) as unknown as OrderDetailResponse

type Diferido = {
  promise: Promise<OrderDetailResponse>
  resolve: (v: OrderDetailResponse) => void
  reject: (e: unknown) => void
}
// Cada llamada a `fetchOrderDetail` crea una lectura que la prueba resuelve o
// rechaza a mano, en el orden que pide el caso.
let lecturas: Diferido[] = []

beforeEach(() => {
  lecturas = []
  fetchMock.mockImplementation(() => {
    let resolve!: Diferido['resolve']
    let reject!: Diferido['reject']
    const promise = new Promise<OrderDetailResponse>((res, rej) => {
      resolve = res
      reject = rej
    })
    lecturas.push({ promise, resolve, reject })
    return promise
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  fetchMock.mockReset()
  // Cada caso es un pedido nuevo aunque reuse el id: lo confirmado en otro no vale aquí.
  resetDoorConfirmationsForTests()
})

function hoja(order: Order) {
  const onConfirm = vi.fn()
  const onNoShow = vi.fn()
  const props = { busy: false, onConfirm, onNoShow, onClose: vi.fn() }
  const ui = (o: Order) => <DeliverSheet detail={detalle(o)} {...props} />
  const view = render(ui(order))
  return { ...view, onConfirm, onNoShow, ui }
}

const flush = () => act(async () => {})
const confirmar = () => screen.getByRole('button', { name: /Confirmar entrega|Comprobando/ })

describe('DeliverSheet (cobro en la puerta)', () => {
  type Respuesta = 'collect' | 'falla' | 'vence'
  const casos: Respuesta[] = ['collect', 'falla', 'vence']

  it.each(
    casos,
  )('CAX-001: la confirmación llegó mientras la relectura (%s) seguía en vuelo: no se pide método ni se envía efectivo', async (respuesta) => {
    vi.useFakeTimers()
    const { rerender, onConfirm, ui } = hoja(orden())
    expect(lecturas).toHaveLength(1)
    expect(confirmar().hasAttribute('disabled')).toBe(true)

    rerender(ui(confirmada()))
    await act(async () => {
      if (respuesta === 'collect') lecturas[0]?.resolve(detalle(orden()))
      else if (respuesta === 'falla') lecturas[0]?.reject(new Error('sin señal'))
      else await vi.advanceTimersByTimeAsync(4000)
    })

    expect(screen.queryByText('Tal cual lo planeado')).toBeNull()
    expect(screen.queryByText('Cambió el método')).toBeNull()
    expect(screen.queryByText(/No pudimos comprobar/)).toBeNull()
    expect(screen.getByText('El restaurante ya confirmó el pago. No cobres nada.')).toBeTruthy()
    expect(confirmar().hasAttribute('disabled')).toBe(false)

    fireEvent.click(confirmar())
    await flush()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith({ paymentReal: 'paid_yape' })
    expect(lecturas).toHaveLength(1)
  })

  it('CAX-002: «Cambió el método» con un mixto inválido no bloquea cuando el negocio confirmó', async () => {
    const { rerender, onConfirm, ui } = hoja(orden())
    fireEvent.click(screen.getByText('Cambió el método'))
    fireEvent.click(screen.getByText('Los dos'))
    expect(screen.getByText(/Las dos partes deben sumar/)).toBeTruthy()

    rerender(ui(confirmada()))
    await act(async () => lecturas[0]?.resolve(detalle(orden())))

    expect(confirmar().hasAttribute('disabled')).toBe(false)
    fireEvent.click(confirmar())
    await flush()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm.mock.calls[0]?.[0]).toStrictEqual({ paymentReal: 'paid_yape' })
  })

  it('CAX-002: «Cambió el método» con un billete insuficiente no bloquea cuando el negocio confirmó', async () => {
    const { rerender, onConfirm, ui } = hoja(orden())
    fireEvent.click(screen.getByText('Cambió el método'))
    fireEvent.click(screen.getByText('Efectivo'))
    fireEvent.change(screen.getByPlaceholderText('Opcional'), { target: { value: '5' } })
    expect(screen.getByText(/No cubre los/)).toBeTruthy()

    rerender(ui(confirmada()))
    await act(async () => lecturas[0]?.resolve(detalle(orden())))

    expect(confirmar().hasAttribute('disabled')).toBe(false)
    fireEvent.click(confirmar())
    await flush()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm.mock.calls[0]?.[0]).toStrictEqual({ paymentReal: 'paid_yape' })
  })

  it('CAX-003: si la hoja se desmonta durante la relectura del toque, no se envía nada', async () => {
    const { unmount, onConfirm } = hoja(orden())
    await act(async () => lecturas[0]?.resolve(detalle(orden())))

    fireEvent.click(confirmar())
    await flush()
    expect(lecturas).toHaveLength(2)

    unmount()
    await act(async () => lecturas[1]?.resolve(detalle(orden())))
    await flush()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('CAX-005: el pedido manual pending_yape cobra como en la base: no relee, no avisa y envía lo planeado', async () => {
    fetchMock.mockRejectedValue(new Error('sin señal'))
    const { onConfirm } = hoja(orden({ isManual: true }))
    await flush()

    expect(screen.queryByText(/No pudimos comprobar/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar entrega' }))
    await flush()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByText(/No pudimos comprobar/)).toBeNull()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm.mock.calls[0]?.[0]).toStrictEqual({ paymentReal: 'paid_yape' })
  })

  it('carrera negocio→motorizado: la relectura del toque trae la confirmación, no se envía y el segundo toque sí', async () => {
    const { onConfirm } = hoja(orden())
    await act(async () => lecturas[0]?.resolve(detalle(orden())))

    fireEvent.click(confirmar())
    await flush()
    await act(async () => lecturas[1]?.resolve(detalle(confirmada())))

    expect(onConfirm).not.toHaveBeenCalled()
    expect(
      screen.getByText('El restaurante acaba de confirmar el pago. No cobres nada.'),
    ).toBeTruthy()

    fireEvent.click(confirmar())
    await flush()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith({ paymentReal: 'paid_yape' })
  })

  it('relectura del toque EN VUELO: llegan props confirmadas y la relectura responde collect: no se envía efectivo ni mixto, queda «No cobres nada» y el siguiente toque envía lo confirmado', async () => {
    const { rerender, onConfirm, ui } = hoja(orden())
    await act(async () => lecturas[0]?.resolve(detalle(orden())))

    fireEvent.click(confirmar())
    await flush()
    expect(lecturas).toHaveLength(2)

    rerender(ui(confirmada()))
    await act(async () => lecturas[1]?.resolve(detalle(orden())))

    expect(onConfirm).not.toHaveBeenCalled()
    expect(screen.queryByText('Tal cual lo planeado')).toBeNull()
    expect(screen.queryByText('Cambió el método')).toBeNull()
    expect(screen.getByText('El restaurante ya confirmó el pago. No cobres nada.')).toBeTruthy()

    fireEvent.click(confirmar())
    await flush()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith({ paymentReal: 'paid_yape' })
  })

  it('aviso antes de enviar: si la relectura del toque falla y el aviso no estaba, el primer toque solo lo muestra y el segundo envía', async () => {
    const { onConfirm } = hoja(orden())
    await act(async () => lecturas[0]?.resolve(detalle(orden())))
    expect(screen.queryByText(/No pudimos comprobar/)).toBeNull()

    fireEvent.click(confirmar())
    await flush()
    await act(async () => lecturas[1]?.reject(new Error('sin señal')))

    expect(onConfirm).not.toHaveBeenCalled()
    expect(screen.getByText(/No pudimos comprobar/)).toBeTruthy()

    fireEvent.click(confirmar())
    await flush()
    await act(async () => lecturas[2]?.reject(new Error('sin señal')))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith({ paymentReal: 'paid_yape' })
  })
})

const AVISO_FALTA = 'Espera 5 minutos y llámalo. Si lo reportas, al cliente le queda una falta.'

describe('DeliverSheet (el cliente no apareció)', () => {
  const armar = () =>
    fireEvent.click(screen.getByRole('button', { name: /El cliente no apareció/ }))

  it('con el pago confirmado no promete una falta que el servidor ya no pone (0306)', async () => {
    hoja(confirmada())
    await flush()
    armar()
    expect(screen.queryByText(/le queda una falta/)).toBeNull()
    expect(screen.getByText(/ya está pagado, así que no le queda ninguna falta/)).toBeTruthy()
  })

  it('un prepago manual que nadie verificó sí avisa la falta: el servidor la pone', async () => {
    hoja(orden({ paymentIntent: 'prepaid', isManual: true }))
    await flush()
    armar()
    expect(screen.getByText(AVISO_FALTA)).toBeTruthy()
  })

  it('un prepago verificado tampoco', async () => {
    hoja(orden({ paymentIntent: 'prepaid', paymentVerifiedAt: '2026-11-27T20:00:00Z' }))
    await flush()
    armar()
    expect(screen.queryByText(/le queda una falta/)).toBeNull()
  })

  it('sin pago confirmado sigue avisando la falta', async () => {
    hoja(orden())
    await flush()
    armar()
    expect(screen.getByText(AVISO_FALTA)).toBeTruthy()
  })

  it('ni «strike» ni «no-show»: el botón dice lo que pasó, y es el que reporta', async () => {
    const { onNoShow } = hoja(orden())
    await flush()
    armar()
    expect(document.body.textContent).not.toMatch(/strike|no-show/i)
    const si = screen.getByRole('button', { name: 'Sí, el cliente no salió' }) as HTMLButtonElement
    await waitFor(() => expect(si.disabled).toBe(false))
    fireEvent.click(si)
    expect(onNoShow).toHaveBeenCalledTimes(1)
  })
})

describe('un mixto «tal cual lo planeado» guarda el reparto que se le enseñó al motorizado', () => {
  const mixto = (over: Partial<Order> = {}) =>
    orden({ paymentIntent: 'pending_mixed', cashAmount: 10, yapeAmount: 15, ...over })
  async function entregar(order: Order) {
    const { onConfirm } = hoja(order)
    await act(async () => lecturas[0]?.resolve(detalle(order)))
    fireEvent.click(confirmar())
    await flush()
    return onConfirm.mock.calls[0]?.[0]
  }

  it('aparte de lo que se cobra: sirve para compararlo con lo registrado', async () => {
    expect(await entregar(mixto())).toStrictEqual({
      paymentReal: 'paid_mixed',
      planned: { cashAmount: 10, yapeAmount: 15 },
    })
  })

  it('sin reparto en el pedido no inventa uno (control)', async () => {
    expect(await entregar(mixto({ cashAmount: null, yapeAmount: null }))).toStrictEqual({
      paymentReal: 'paid_mixed',
    })
  })
})
