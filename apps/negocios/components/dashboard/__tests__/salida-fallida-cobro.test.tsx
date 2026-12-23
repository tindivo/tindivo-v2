// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  beginConfirmation,
  type ConfirmationOutcome,
  rememberConfirmation,
  resetConfirmationMemoryForTests,
} from '@/features/pedidos/lib/payment-confirmation-memory'
import type { OrderVM } from '@/lib/orders/view-model'
import { bindSessionOwner } from '@/lib/session-scope'
import { signOutDevice } from '@/lib/sign-out'
import { CocinaCard } from '../cards'
import { type DetailActions, DetailScreen } from '../pedido-detail'
import { buildComandaHtml, printComanda } from '../pedido-detail/comanda-ticket'

/**
 * CAX-D-001: la cajera pulsa «Cerrar sesión» y la red no deja. Sigue dentro, con el tablero viejo, y lo que sabía del
 * pago (confirmado o incierto) tiene que seguir valiendo: si se olvida, vuelve la orden de cobrar un pago que ya entró y
 * desaparece el aviso de devolución al cancelar. Otra cuenta, en cambio, no lo ve.
 */

let responder: (r: 'ok' | 'error') => void = () => {}
vi.mock('@tindivo/supabase', () => ({
  closeLocalSession: () =>
    new Promise<'ok' | 'error'>((resolve) => {
      responder = resolve
    }),
}))
vi.mock('@tindivo/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tindivo/ui')>()),
  unsubscribeFromPush: async () => 'nothing-to-do',
}))
vi.mock('@/hooks/use-push-status', () => ({ olvidarApagado: () => {} }))
vi.mock('@/lib/supabase/client', () => ({ getSupabaseBrowser: () => ({}) }))
vi.mock('@/features/pedidos/lib/proof-url', () => ({
  getProofUrl: async () => null,
  prefetchProofUrl: () => {},
}))
vi.mock('@/hooks/use-queue-lead', () => ({
  useBusinessTimers: () => ({
    queueLeadMinutes: 5,
    deliveryLateMinutes: 20,
    noShowWaitMinutes: 10,
  }),
}))
vi.mock('../pedido-detail/comanda-ticket', async (importOriginal) => {
  const real = await importOriginal<typeof import('../pedido-detail/comanda-ticket')>()
  return { ...real, printComanda: vi.fn() }
})

const MANDA_COBRAR = /(?<!\bno )\bc[oó]br(?:a|ar|ale|arle|as|e|ando)\b/i

const viejo = {
  rowId: 'row-a',
  id: 'AAAAAAAA',
  source: 'web',
  payment: 'pending_wallet',
  status: 'preparing',
  state: 'cooking',
  method: 'delivery',
  amount: 20,
  deliveryFee: 5,
  subtotal: 20,
  total: 25,
  customer: 'Ana',
  yaCobrado: false,
  paymentReal: null,
  proofStatus: 'rejected',
  proofUrl: null,
  proofAttempt: 2,
  riskFlags: {},
  minutesLeft: 10,
} as unknown as OrderVM

const acciones = new Proxy({}, { get: () => () => {} }) as DetailActions
const detalle = () => (
  <DetailScreen
    order={{ ...viejo }}
    items={[{ qty: 1, name: 'Lomo saltado', mods: null, note: null, price: 20 }]}
    proofUrl={null}
    paymentQrs={[]}
    busy={false}
    actions={acciones}
  />
)

async function salidaFallida() {
  const saliendo = signOutDevice()
  await act(async () => {})
  responder('error')
  expect(await saliendo).toBe('error')
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  bindSessionOwner('cajera-a')
})
afterEach(() => {
  cleanup()
  resetConfirmationMemoryForTests()
  bindSessionOwner(null)
  vi.mocked(printComanda).mockClear()
  vi.restoreAllMocks()
})

describe.each<[ConfirmationOutcome, RegExp, RegExp]>([
  ['confirmed', /Ingreso confirmado/, /se registra la devolución de S\/ 25/],
  [
    'uncertain',
    /No sabemos si se guardó tu confirmación/,
    /Si quedó, al cancelar se registra la devolución de S\/ 25/,
  ],
])('pago %s, salida fallida y tablero viejo', (sabido, enElDetalle, alCancelar) => {
  beforeEach(async () => {
    rememberConfirmation('row-a', sabido, 2)
    await salidaFallida()
  })

  it('el detalle y la tarjeta del tablero siguen sin mandar cobrar', () => {
    render(detalle())
    expect(screen.getByText(enElDetalle)).toBeTruthy()
    expect(screen.queryAllByText(MANDA_COBRAR)).toHaveLength(0)
    cleanup()
    render(<CocinaCard order={{ ...viejo }} />)
    expect(screen.queryAllByText(MANDA_COBRAR)).toHaveLength(0)
  })

  it('lo que se imprime sigue sin mandar cobrar', () => {
    render(detalle())
    fireEvent.click(screen.getByTitle('Imprimir comanda'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Motorizado/ }))
    const impreso = vi.mocked(printComanda).mock.calls[0]?.[0]
    const html = buildComandaHtml(impreso as Parameters<typeof buildComandaHtml>[0])
    expect(html).not.toMatch(MANDA_COBRAR)
  })

  it('cancelar sigue avisando de la devolución', () => {
    render(detalle())
    fireEvent.click(screen.getByRole('button', { name: /Cancelar este pedido/ }))
    expect(screen.getByText(alCancelar)).toBeTruthy()
  })

  it('otra cuenta que entra después no lo ve', () => {
    bindSessionOwner('cajera-b')
    render(detalle())
    expect(screen.queryByText(enElDetalle)).toBeNull()
    expect(screen.getByRole('button', { name: 'Ya me llegó el pago' })).toBeTruthy()
  })
})

it('mientras la salida espera a la red tampoco se olvida: la cajera sigue mirando el tablero', async () => {
  rememberConfirmation('row-a', 'confirmed', 2)
  const saliendo = signOutDevice()
  await act(async () => {})
  render(detalle())
  expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy()
  responder('ok')
  expect(await saliendo).toBe('ok')
})

it('una confirmación que responde durante la salida fallida se apunta: es de la misma sesión', async () => {
  const enVuelo = beginConfirmation('row-a', 2)
  await salidaFallida()
  enVuelo('confirmed')
  render(detalle())
  expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy()
})
