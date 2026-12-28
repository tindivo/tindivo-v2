// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrderDetailResponse } from '@/lib/types'

/**
 * «Reportar que no apareció» de la ficha cancelaba el pedido y ponía la falta con un solo toque (autorizado por Jesús,
 * 2026-12-27): ahora confirma como la hoja de cobro, con la misma pieza y los mismos textos.
 */

vi.mock('@/lib/orders/detail-cache', () => ({
  fetchOrderDetail: vi.fn(() => new Promise(() => {})),
}))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }))
let espera = 5
vi.mock('@/hooks/use-queue-lead', () => ({
  useDriverTimers: () => ({
    queueLeadMinutes: 5,
    deliveryLateMinutes: 20,
    noShowWaitMinutes: espera,
  }),
}))
vi.mock('../customer-card', () => ({ CustomerCard: () => null }))
vi.mock('../destination-card', () => ({ DestinationCard: () => null }))
vi.mock('../collect-card', () => ({ CollectCard: () => null }))

const { resetDoorConfirmationsForTests, markDoorConfirmed } = await import(
  '@/lib/orders/door-confirmations'
)
const { sessionEpoch } = await import('@/lib/session-scope')
const { MomentPickedUp } = await import('../moment-picked-up')
const { DeliverSheet } = await import('../deliver-sheet')
const { NoShowConfirm } = await import('../no-show-confirm')

const AHORA = Date.parse('2026-12-20T00:30:00Z')
const FALTA = 'Espera 5 minutos y llámalo. Si lo reportas, al cliente le queda una falta.'

function detalle(over: Record<string, unknown> = {}) {
  return {
    order: {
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
      arrivedAtCustomerAt: new Date(AHORA - 6 * 60_000).toISOString(),
      ...over,
    },
    business: { name: 'Pollería', yapeNumber: null, paymentQrs: [] },
  } as unknown as OrderDetailResponse
}
const onNoShow = vi.fn()

const sitios = {
  'la ficha': {
    abre: 'Reportar que no apareció',
    ui: (d: OrderDetailResponse) => (
      <MomentPickedUp detail={d} onReport={() => {}} onNoShow={onNoShow} />
    ),
  },
  'la hoja de cobro': {
    abre: 'El cliente no apareció',
    ui: (d: OrderDetailResponse) => (
      <DeliverSheet
        detail={d}
        busy={false}
        onConfirm={() => {}}
        onNoShow={onNoShow}
        onClose={() => {}}
      />
    ),
  },
}
const boton = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const pasa = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

beforeEach(() => {
  vi.useFakeTimers({ now: AHORA })
  onNoShow.mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  resetDoorConfirmationsForTests()
})

describe.each(Object.entries(sitios))('%s', (_sitio, { abre, ui }) => {
  const arma = () => fireEvent.click(boton(new RegExp(abre)))

  it('el primer toque no envía nada: dice lo que pasa y pide confirmar', async () => {
    render(ui(detalle()))
    arma()
    expect(onNoShow).not.toHaveBeenCalled()
    expect(screen.getByText(FALTA)).toBeTruthy()

    await pasa(1000)
    fireEvent.click(boton('Sí, el cliente no salió'))
    expect(onNoShow).toHaveBeenCalledTimes(1)
  })

  it('un doble toque no confirma: el botón tarda en activarse y no es el primero', async () => {
    render(ui(detalle()))
    arma()
    await pasa(300)
    expect(boton('Sí, el cliente no salió').disabled).toBe(true)
    fireEvent.click(boton('Sí, el cliente no salió'))
    expect(onNoShow).not.toHaveBeenCalled()
    // Donde estaba el dedo queda el texto (la ficha) o «Cancelar» (la hoja), nunca el rojo.
    const si = boton('Sí, el cliente no salió')
    expect(si.compareDocumentPosition(screen.getByText(FALTA))).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    )
    expect(si.nextElementSibling).toBe(boton('Cancelar'))
  })

  it('«Cancelar» vuelve atrás sin enviar', async () => {
    render(ui(detalle()))
    arma()
    await pasa(1000)
    fireEvent.click(boton('Cancelar'))
    expect(screen.queryByText(FALTA)).toBeNull()
    expect(boton(new RegExp(abre))).toBeTruthy()
    expect(onNoShow).not.toHaveBeenCalled()
  })

  it.each([
    ['el detalle trae el pago confirmado', { paymentVerifiedAt: '2026-12-20T00:10:00Z' }, false],
    ['otra vista ya lo vio confirmado', {}, true],
  ])('no habla de falta si %s', async (_caso, over, visto) => {
    if (visto) markDoorConfirmed('ord-1', sessionEpoch())
    render(ui(detalle(over)))
    arma()
    expect(screen.queryByText(FALTA)).toBeNull()
    expect(screen.getByText(/ya está pagado, así que no le queda ninguna falta/)).toBeTruthy()
  })
})

it('mientras se envía, «Cancelar» tampoco se toca', () => {
  render(<NoShowConfirm order={detalle().order} busy onConfirm={() => {}} onCancel={() => {}} />)
  expect(boton('Cancelar').disabled).toBe(true)
})

it('la hoja llena se desplaza hasta el final: la confirmación se ve entera y «Cancelar» queda bajo el dedo', () => {
  const alto = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
  render(sitios['la hoja de cobro'].ui(detalle()))
  const caja = screen.getByRole('dialog').querySelector('.overflow-y-auto') as HTMLElement
  expect(caja.scrollTop).toBe(0)
  fireEvent.click(boton(/El cliente no apareció/))
  expect(caja.scrollTop).toBe(900)
  alto.mockRestore()
})

it('la ficha no deja ni abrir la confirmación antes de que se cumpla la espera', () => {
  render(sitios['la ficha'].ui(detalle({ arrivedAtCustomerAt: new Date(AHORA).toISOString() })))
  expect(boton(/Cliente no responde/).disabled).toBe(true)
})

/** CAX-DE-005: el plazo lo decide el admin (`timers.noShowWaitMinutes`), y los textos decían siempre cinco. */
describe.each([
  [10, '10 minutos', '10 min'],
  [3, '3 minutos', '3 min'],
  [1, '1 minuto', '1 min'],
])('con un plazo de %i', (minutos, largo, corto) => {
  const llego = (hace: number) =>
    detalle({ arrivedAtCustomerAt: new Date(AHORA - hace * 60_000).toISOString() })
  beforeEach(() => {
    espera = minutos
    vi.useFakeTimers({ now: AHORA })
  })
  afterEach(() => {
    espera = 5
    vi.useRealTimers()
  })

  it.each([
    ['sin pagar', {}, `Espera ${largo} y llámalo. Si lo reportas, al cliente le queda una falta.`],
    [
      'pagado',
      { paymentVerifiedAt: '2026-12-20T00:00:00Z' },
      `Espera ${corto} e intenta contactar. Este pedido ya está pagado, así que no le queda ninguna falta al cliente.`,
    ],
  ])('la confirmación dice ese plazo (%s)', (_n, over, texto) => {
    render(<NoShowConfirm order={detalle(over).order} onConfirm={() => {}} onCancel={() => {}} />)
    expect(screen.getByText(texto)).toBeTruthy()
  })

  it('la ficha dice que se cumplió ese plazo, y solo entonces deja reportar', () => {
    render(<MomentPickedUp detail={llego(minutos)} onReport={() => {}} onNoShow={() => {}} />)
    expect(screen.getByText(`Se ha cumplido la ventana de espera de ${largo}.`)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Reportar que no apareció/ })).toBeTruthy()
    cleanup()

    render(<MomentPickedUp detail={llego(minutos - 0.5)} onReport={() => {}} onNoShow={() => {}} />)
    expect(screen.getByText('Esperando respuesta del cliente (0:30 restante).')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Reportar que no apareció/ })).toBeNull()
  })
})
