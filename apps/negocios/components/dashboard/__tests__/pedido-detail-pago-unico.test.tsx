// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  confirmationOutcome,
  resetConfirmationMemoryForTests,
} from '@/features/pedidos/lib/payment-confirmation-memory'
import type { OrderVM } from '@/lib/orders/view-model'
import { type DetailActions, DetailScreen } from '../pedido-detail'

vi.mock('@/lib/supabase/client', () => ({ getSupabaseBrowser: () => ({}) }))
vi.mock('@/features/pedidos/lib/proof-url', () => ({ getProofUrl: async () => null }))

/**
 * Toda orden de cobro: «cobrar», «cobra», «cobras», «cóbrale», «cobrarle», «cobre», «cobrando». No cuenta la negación («no cobrar», «el motorizado
 * no cobra»), que es justo lo contrario.
 */
const MANDA_COBRAR = /(?<!\bno )\bc[oó]br(?:a|ar|ale|arle|as|e|ando)\b/i

afterEach(() => {
  cleanup()
  resetConfirmationMemoryForTests()
})

function pedidoViejo(): OrderVM {
  return {
    rowId: 'row-a',
    id: 'AAAAAAAA',
    source: 'web',
    payment: 'pending_wallet',
    status: 'preparing',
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
  } as unknown as OrderVM
}

// Cualquier acción no usada en la prueba es un no-op.
const actions = new Proxy(
  { onConfirmDeliveryPayment: async () => 'confirmed' as const },
  { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => {}) },
) as unknown as DetailActions

describe('DetailScreen · pago único: nunca «cobra» y «confirmado» a la vez', () => {
  it('con el tablero viejo y la confirmación respondida, no queda nada que mande cobrar', async () => {
    const order = pedidoViejo()
    const { rerender } = render(
      <DetailScreen
        order={order}
        items={[]}
        proofUrl={null}
        paymentQrs={[]}
        busy={false}
        actions={actions}
      />,
    )
    expect(screen.getByText(/Cobrar con billetera digital/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Ya me llegó el pago' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, me llegó' }))
    await waitFor(() => expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy())

    // El tablero sigue viejo: se vuelve a pintar con el mismo pedido.
    rerender(
      <DetailScreen
        order={{ ...order }}
        items={[]}
        proofUrl={null}
        paymentQrs={[]}
        busy={false}
        actions={actions}
      />,
    )
    expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy()
    expect(screen.queryAllByText(MANDA_COBRAR)).toHaveLength(0)
    expect(screen.queryByText(/paga en la puerta/i)).toBeNull()
    // La tarjeta recibe el pedido crudo: la memoria no se borra sola.
    expect(confirmationOutcome('row-a')).toBe('confirmed')
  })

  // CAX-006 + PRUEBAS-001 (R2 de c9): la regresión de desmontar el detalle ENTERO (cerrar el pedido) y volver a
  // abrirlo con el tablero viejo, y la de pasar A→B→A, sobre la pantalla real que monta la tarjeta (pedido-detail
  // 770-783), no solo sobre la tarjeta suelta.
  const OFERTAS_DE_CONFIRMAR = [
    'Ya me llegó el pago',
    'Confirmar ingreso',
    'Sí, me llegó',
    'Volver a confirmar',
  ]

  function detalle(order: OrderVM, acts: DetailActions = actions) {
    return (
      <DetailScreen
        order={order}
        items={[]}
        proofUrl={null}
        paymentQrs={[]}
        busy={false}
        actions={acts}
      />
    )
  }

  function conConfirmacion(resultado: 'confirmed' | 'uncertain') {
    const onConfirmDeliveryPayment = vi.fn(async () => resultado)
    const acts = new Proxy(
      { onConfirmDeliveryPayment },
      { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => {}) },
    ) as unknown as DetailActions
    return { acts, onConfirmDeliveryPayment }
  }

  async function confirmarEnDetalle() {
    fireEvent.click(screen.getByRole('button', { name: 'Ya me llegó el pago' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, me llegó' }))
  }

  function sinOfertaDeConfirmar() {
    for (const name of OFERTAS_DE_CONFIRMAR) {
      expect(screen.queryByRole('button', { name }), name).toBeNull()
    }
  }

  it('confirmado: cerrar el detalle y reabrirlo con el tablero viejo no vuelve a ofrecer confirmar ni a mandar cobrar', async () => {
    const viejo = pedidoViejo()
    const { acts, onConfirmDeliveryPayment } = conConfirmacion('confirmed')
    const abierto = render(detalle(viejo, acts))
    await confirmarEnDetalle()
    await waitFor(() => expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy())
    abierto.unmount()
    expect(screen.queryByText(/Ingreso confirmado/)).toBeNull()

    render(detalle({ ...viejo }, acts))
    expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy()
    sinOfertaDeConfirmar()
    expect(screen.queryAllByText(MANDA_COBRAR)).toHaveLength(0)
    expect(screen.queryByText(/paga en la puerta/i)).toBeNull()
    expect(onConfirmDeliveryPayment).toHaveBeenCalledTimes(1)
  })

  it('confirmado: pasar de A a B y volver a A con el tablero viejo; B no hereda y A sigue confirmado', async () => {
    const a = pedidoViejo()
    const b = { ...pedidoViejo(), rowId: 'row-b', id: 'BBBBBBBB' } as OrderVM
    const { acts } = conConfirmacion('confirmed')
    const { rerender } = render(detalle(a, acts))
    await confirmarEnDetalle()
    await waitFor(() => expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy())

    rerender(detalle(b, acts))
    expect(screen.queryByText(/Ingreso confirmado/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Ya me llegó el pago' })).toBeTruthy()

    rerender(detalle({ ...a }, acts))
    expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy()
    sinOfertaDeConfirmar()
    expect(screen.queryAllByText(MANDA_COBRAR)).toHaveLength(0)
    expect(screen.queryByText(/paga en la puerta/i)).toBeNull()
  })

  it('incierto: cerrar y reabrir el detalle sigue pidiendo volver a confirmar, sin «paga en la puerta»; A→B→A igual', async () => {
    const a = pedidoViejo()
    const b = { ...pedidoViejo(), rowId: 'row-b', id: 'BBBBBBBB' } as OrderVM
    const { acts } = conConfirmacion('uncertain')
    const abierto = render(detalle(a, acts))
    await confirmarEnDetalle()
    await waitFor(() =>
      expect(screen.getByText(/No sabemos si se guardó tu confirmación/)).toBeTruthy(),
    )
    abierto.unmount()

    const { rerender } = render(detalle({ ...a }, acts))
    expect(screen.getByText(/No sabemos si se guardó tu confirmación/)).toBeTruthy()
    expect(screen.queryByText(/paga en la puerta/i)).toBeNull()
    expect(screen.queryByText(/Ingreso confirmado/)).toBeNull()
    expect(confirmationOutcome('row-a')).toBe('uncertain')

    rerender(detalle(b, acts))
    expect(screen.queryByText(/No sabemos si se guardó tu confirmación/)).toBeNull()
    rerender(detalle({ ...a }, acts))
    expect(screen.getByText(/No sabemos si se guardó tu confirmación/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Volver a confirmar' })).toBeTruthy()
    expect(screen.queryByText(/paga en la puerta/i)).toBeNull()
  })

  it('reconciliación: cuando el tablero trae el pago confirmado, la memoria se borra y el detalle sigue confirmado al reabrir', async () => {
    const viejo = pedidoViejo()
    const { acts } = conConfirmacion('confirmed')
    const { rerender, unmount } = render(detalle(viejo, acts))
    await confirmarEnDetalle()
    await waitFor(() => expect(confirmationOutcome('row-a')).toBe('confirmed'))

    const alDia = { ...viejo, yaCobrado: true } as OrderVM
    rerender(detalle(alDia, acts))
    await waitFor(() => expect(confirmationOutcome('row-a')).toBeUndefined())
    unmount()

    render(detalle(alDia, acts))
    expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy()
    sinOfertaDeConfirmar()
    expect(screen.queryAllByText(MANDA_COBRAR)).toHaveLength(0)
  })
})

describe('DetailScreen · cancelar un pago ya confirmado avisa de la devolución (DA-28)', () => {
  const abrirCancelar = (order: OrderVM) => {
    render(
      <DetailScreen
        order={order}
        items={[]}
        proofUrl={null}
        paymentQrs={[]}
        busy={false}
        actions={actions}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Cancelar este pedido/ }))
  }

  it('pago único confirmado: el modal dice cuánto se devuelve', () => {
    abrirCancelar({ ...pedidoViejo(), yaCobrado: true, proofStatus: 'verified', proofAttempt: 1 })
    expect(screen.getByText(/se registra la devolución de S\/ 25/)).toBeTruthy()
  })

  it('tablero viejo: recién confirmado (proofStatus sin refrescar) también avisa', async () => {
    abrirCancelar(pedidoViejo())
    fireEvent.click(screen.getByRole('button', { name: /Cancelar acción/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Ya me llegó el pago' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, me llegó' }))
    await waitFor(() => expect(screen.getByText(/Ingreso confirmado/)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Cancelar este pedido/ }))
    expect(screen.getByText(/se registra la devolución de S\/ 25/)).toBeTruthy()
  })

  it('confirmación sin respuesta: avisa de que la devolución puede registrarse, sin darla por hecha', async () => {
    const inciertas = new Proxy(
      { onConfirmDeliveryPayment: async () => 'uncertain' as const },
      { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => {}) },
    ) as unknown as DetailActions
    render(
      <DetailScreen
        order={pedidoViejo()}
        items={[]}
        proofUrl={null}
        paymentQrs={[]}
        busy={false}
        actions={inciertas}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Ya me llegó el pago' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, me llegó' }))
    await waitFor(() => expect(confirmationOutcome('row-a')).toBe('uncertain'))
    fireEvent.click(screen.getByRole('button', { name: /Cancelar este pedido/ }))
    expect(
      screen.getByText(/Si quedó, al cancelar se registra la devolución de S\/ 25/),
    ).toBeTruthy()
    expect(screen.queryByText(/Ya confirmaste este pago/)).toBeNull()
  })

  it('prepago verificado: avisa', () => {
    abrirCancelar({ ...pedidoViejo(), payment: 'prepaid', proofStatus: 'verified' })
    expect(screen.getByText(/se registra la devolución/)).toBeTruthy()
  })

  it('manual o recojo con el cobro hecho: no hay devolución que avisar', () => {
    abrirCancelar({ ...pedidoViejo(), source: 'manual', yaCobrado: true, proofStatus: null })
    expect(screen.queryByText(/devolución/)).toBeNull()
    cleanup()
    abrirCancelar({ ...pedidoViejo(), method: 'pickup', yaCobrado: true, proofStatus: null })
    expect(screen.queryByText(/devolución/)).toBeNull()
  })

  it('importe 0: el trigger no registra nada, el modal no promete nada', () => {
    abrirCancelar({ ...pedidoViejo(), yaCobrado: true, proofStatus: 'verified', total: 0 })
    expect(screen.queryByText(/devolución/)).toBeNull()
  })

  it('pago único sin confirmar: no hay aviso de devolución', () => {
    abrirCancelar({ ...pedidoViejo(), proofStatus: null, proofAttempt: 0 })
    expect(screen.queryByText(/devolución/)).toBeNull()
  })
})
