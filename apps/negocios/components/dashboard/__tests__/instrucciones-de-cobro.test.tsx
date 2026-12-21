// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetConfirmationMemoryForTests } from '@/features/pedidos/lib/payment-confirmation-memory'
import type { OrderVM } from '@/lib/orders/view-model'
import { CocinaCard } from '../cards'
import { type DetailActions, DetailScreen } from '../pedido-detail'
import { buildComandaHtml, printComanda } from '../pedido-detail/comanda-ticket'

/**
 * D-001 (R1 de la versión final, lote D): toda superficie del negocio que da instrucciones de cobro lee el mismo
 * estado del pago único que la tarjeta que lo confirma.
 *
 * - Respuesta perdida (incierta) con el tablero viejo: ni el detalle, ni la vista previa de la comanda, ni lo que se
 *   imprime mandan cobrar, y tampoco afirman que el pago entró.
 * - Respuesta confirmada con el refresco fallido: al cerrar el detalle, la tarjeta real del tablero (que recibe el
 *   pedido crudo) no manda cobrar.
 */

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

/**
 * Toda orden de cobro: «cobrar», «cobra», «cobras», «cóbrale», «cobrarle», «cobre», «cobrando». No cuenta la negación («no cobrar», «el motorizado
 * no cobra»), que es justo lo contrario.
 */
const MANDA_COBRAR = /(?<!\bno )\bc[oó]br(?:a|ar|ale|arle|as|e|ando)\b/i

afterEach(() => {
  cleanup()
  resetConfirmationMemoryForTests()
  vi.mocked(printComanda).mockClear()
})

function pedidoViejo(): OrderVM {
  return {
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
}

const items = [{ qty: 1, name: 'Lomo saltado', mods: null, note: null, price: 20 }]

function acciones(resultado: 'confirmed' | 'uncertain') {
  return new Proxy(
    { onConfirmDeliveryPayment: vi.fn(async () => resultado) },
    { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => {}) },
  ) as unknown as DetailActions
}

function detalle(order: OrderVM, acts: DetailActions) {
  return (
    <DetailScreen
      order={order}
      items={items}
      proofUrl={null}
      paymentQrs={[]}
      busy={false}
      actions={acts}
    />
  )
}

async function confirmarEnDetalle() {
  fireEvent.click(screen.getByRole('button', { name: 'Ya me llegó el pago' }))
  fireEvent.click(screen.getByRole('button', { name: 'Sí, me llegó' }))
}

describe('D-001 · respuesta perdida con el tablero viejo', () => {
  it('el detalle completo no manda cobrar ni da el pago por confirmado', async () => {
    const viejo = pedidoViejo()
    const acts = acciones('uncertain')
    const { rerender } = render(detalle(viejo, acts))
    await confirmarEnDetalle()
    await waitFor(() =>
      expect(screen.getByText(/No sabemos si se guardó tu confirmación/)).toBeTruthy(),
    )
    rerender(detalle({ ...viejo }, acts))

    expect(screen.queryAllByText(MANDA_COBRAR)).toHaveLength(0)
    expect(screen.queryByText(/Ingreso confirmado/)).toBeNull()
    expect(screen.queryByText(/ya pagó/i)).toBeNull()
    expect(screen.queryByText(/paga en la puerta/i)).toBeNull()
  })

  it('la vista previa de la comanda (cocina y motorizado) no manda cobrar', async () => {
    const acts = acciones('uncertain')
    render(detalle(pedidoViejo(), acts))
    await confirmarEnDetalle()
    await waitFor(() =>
      expect(screen.getByText(/No sabemos si se guardó tu confirmación/)).toBeTruthy(),
    )

    fireEvent.click(screen.getByTitle('Ver comanda en grande'))
    const modal = screen.getByRole('dialog', { name: 'Comanda de pedido' })
    fireEvent.click(within(modal).getByRole('button', { name: /Vista Motorizado/ }))
    expect(within(modal).queryAllByText(MANDA_COBRAR)).toHaveLength(0)
    expect(screen.queryByText(/paga en la puerta/i)).toBeNull()
  })

  it('lo que se imprime (desde el detalle) no manda cobrar ni dice que ya pagó', async () => {
    const acts = acciones('uncertain')
    render(detalle(pedidoViejo(), acts))
    await confirmarEnDetalle()
    await waitFor(() =>
      expect(screen.getByText(/No sabemos si se guardó tu confirmación/)).toBeTruthy(),
    )

    fireEvent.click(screen.getByTitle('Imprimir comanda'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Motorizado/ }))
    const impreso = vi.mocked(printComanda).mock.calls[0]?.[0]
    expect(impreso).toBeTruthy()
    const html = buildComandaHtml(impreso as Parameters<typeof buildComandaHtml>[0])
    expect(html).not.toContain('COBRAR')
    expect(html).not.toContain('YA PAGÓ')
    expect(html).not.toMatch(/paga en la puerta/i)
    expect(screen.queryByText(/paga en la puerta/i)).toBeNull()
  })
})

describe('D-001 · respuesta confirmada con el refresco fallido', () => {
  it('al cerrar el detalle, la tarjeta real del tablero no manda cobrar', async () => {
    const viejo = pedidoViejo()
    const acts = acciones('confirmed')
    const abierto = render(detalle(viejo, acts))
    await confirmarEnDetalle()
    await waitFor(() => expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy())
    abierto.unmount()

    // El tablero no se refrescó: la tarjeta recibe el mismo pedido crudo.
    render(<CocinaCard order={{ ...viejo }} />)
    expect(screen.queryAllByText(MANDA_COBRAR)).toHaveLength(0)
    expect(screen.getByText('Pagado · no cobrar')).toBeTruthy()
  })

  it('con la respuesta incierta, la tarjeta del tablero tampoco manda cobrar ni da el pago por hecho', async () => {
    const viejo = pedidoViejo()
    const acts = acciones('uncertain')
    const abierto = render(detalle(viejo, acts))
    await confirmarEnDetalle()
    await waitFor(() =>
      expect(screen.getByText(/No sabemos si se guardó tu confirmación/)).toBeTruthy(),
    )
    abierto.unmount()

    render(<CocinaCard order={{ ...viejo }} />)
    expect(screen.queryAllByText(MANDA_COBRAR)).toHaveLength(0)
    expect(screen.queryByText(/Pagado/)).toBeNull()
    expect(screen.queryByText(/paga en la puerta/i)).toBeNull()
  })
})
