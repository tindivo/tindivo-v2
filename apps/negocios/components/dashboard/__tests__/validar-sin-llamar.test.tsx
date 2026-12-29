// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrderVM } from '@/lib/orders/view-model'
import { type DetailActions, DetailScreen } from '../pedido-detail'

/**
 * La cajera ya no valida llamando (Jesús, 2026-12-29): el detalle no se lo pide ni ofrece rechazar porque «no responde
 * llamada». El celular del cliente sigue a la vista, y aceptar o rechazar funciona igual.
 */

vi.mock('@/lib/supabase/client', () => ({ getSupabaseBrowser: () => ({}) }))
vi.mock('@/features/pedidos/lib/proof-url', () => ({ getProofUrl: async () => null }))

afterEach(cleanup)

const actions = new Proxy({}, { get: () => () => {} }) as DetailActions

function pedido(over: Partial<OrderVM> = {}): OrderVM {
  return {
    rowId: 'row-a',
    id: 'AAAAAAAA',
    source: 'web',
    payment: 'pending_cash',
    status: 'validando',
    state: 'validando',
    method: 'delivery',
    amount: 20,
    deliveryFee: 5,
    subtotal: 20,
    total: 25,
    customer: 'Ana',
    phone: '+51900000001',
    countdownSec: 400,
    yaCobrado: false,
    paymentReal: null,
    proofStatus: null,
    proofUrl: null,
    proofAttempt: 0,
    requiresValidation: true,
    validationReasonCode: 'standard_validation_rule',
    riskFlags: {},
    ...over,
  } as unknown as OrderVM
}

function abrir(order: OrderVM, props: { proofUrl?: string } = {}) {
  return render(
    <DetailScreen
      order={order}
      items={[]}
      proofUrl={props.proofUrl ?? null}
      paymentQrs={[]}
      busy={false}
      mobile
      actions={actions}
    />,
  )
}

describe('DetailScreen · validar no es llamar al cliente', () => {
  it.each([
    'pending_cash',
    'pending_wallet',
    'pending_mixed',
  ] as const)('por validar con %s: no pide llamar y su celular sigue a la vista', (payment) => {
    const { container } = abrir(pedido({ payment }))
    expect(screen.queryByText(/llama(r)? al cliente/i)).toBeNull()
    expect(container.querySelector('a[href="tel:+51900000001"]')).not.toBeNull()
  })

  it.each([null, ''])('sin celular (%j) no hay enlace roto y se puede aceptar', (phone) => {
    const { container } = abrir(pedido({ phone }))
    expect(container.querySelector('a[href^="tel:"]')).toBeNull()
    expect(screen.getByRole('button', { name: /Aceptar pedido$/ })).toBeTruthy()
  })

  it('«Aceptar pedido» abre la confirmación', () => {
    abrir(pedido())
    const aceptar = screen.getByRole('button', { name: /Aceptar pedido$/ }) as HTMLButtonElement
    expect(aceptar.disabled).toBe(false)
    fireEvent.click(aceptar)
    expect(screen.getByRole('button', { name: /Confirmar y empezar/ })).toBeTruthy()
  })

  it('«Rechazar» ofrece los motivos, sin el de la llamada', () => {
    abrir(pedido())
    fireEvent.click(screen.getByRole('button', { name: /Rechazar$/ }))
    expect(screen.getByText('Producto agotado')).toBeTruthy()
    expect(screen.getByText('Otro')).toBeTruthy()
    expect(screen.queryByText(/llamada/i)).toBeNull()
  })

  it('un prepago con captura sigue pidiendo confirmar el pago', () => {
    abrir(pedido({ payment: 'prepaid', proofAttempt: 1 }), { proofUrl: 'https://x/c.jpg' })
    expect(screen.getByRole('button', { name: /Confirmar pago$/ })).toBeTruthy()
  })
})
