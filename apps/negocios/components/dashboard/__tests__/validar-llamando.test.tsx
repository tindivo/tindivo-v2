// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrderVM } from '@/lib/orders/view-model'
import { type DetailActions, DetailScreen } from '../pedido-detail'

/**
 * Un pedido por validar decía «Validar antes de cocinar» y dejaba solo «Rechazar» y «Aceptar pedido»: en ningún lado
 * decía que validar es llamar. El detalle lo dice y da el botón, solo cuando toca llamar.
 */

vi.mock('@/lib/supabase/client', () => ({ getSupabaseBrowser: () => ({}) }))
vi.mock('@/features/pedidos/lib/proof-url', () => ({ getProofUrl: async () => null }))

const FRASE = 'Llama al cliente y confirma el pedido antes de aceptar.'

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

function abrir(order: OrderVM, props: { proofUrl?: string; isLoadingActions?: boolean } = {}) {
  return render(
    <DetailScreen
      order={order}
      items={[]}
      proofUrl={props.proofUrl ?? null}
      isLoadingActions={props.isLoadingActions}
      paymentQrs={[]}
      busy={false}
      mobile
      actions={actions}
    />,
  )
}

const llamar = () => screen.queryByRole('link', { name: /Llamar al cliente$/ })

function sinLlamada() {
  expect(screen.queryByText(FRASE)).toBeNull()
  expect(llamar()).toBeNull()
}

describe('DetailScreen · validar es llamar al cliente', () => {
  it.each([
    'pending_cash',
    'pending_wallet',
    'pending_mixed',
  ] as const)('por validar con %s: dice que hay que llamar y el botón marca su celular', (payment) => {
    abrir(pedido({ payment }))
    const frase = screen.getByText(FRASE)
    const boton = llamar()
    expect(boton?.getAttribute('href')).toBe('tel:+51900000001')
    // 48 px de toque.
    expect(boton?.className).toContain('min-h-12')
    // Arriba de los botones, en este orden: qué hacer, llamar, decidir.
    const aceptar = screen.getByRole('button', { name: /Aceptar pedido$/ })
    const { DOCUMENT_POSITION_FOLLOWING: despues } = Node
    expect(frase.compareDocumentPosition(boton as Node) & despues).toBeTruthy()
    expect((boton as Node).compareDocumentPosition(aceptar) & despues).toBeTruthy()
  })

  it('no bloquea: «Rechazar» y «Aceptar pedido» responden sin haber llamado', () => {
    abrir(pedido())
    const rechazar = screen.getByRole('button', { name: /Rechazar$/ }) as HTMLButtonElement
    const aceptar = screen.getByRole('button', { name: /Aceptar pedido$/ }) as HTMLButtonElement
    expect(rechazar.disabled).toBe(false)
    expect(aceptar.disabled).toBe(false)
    fireEvent.click(aceptar)
    expect(screen.getByRole('button', { name: /Confirmar y empezar/ })).toBeTruthy()
  })

  it.each([null, ''])('sin celular (%j) no hay botón roto y se puede decidir igual', (phone) => {
    const { container } = abrir(pedido({ phone }))
    expect(llamar()).toBeNull()
    expect(container.querySelector('a[href^="tel:"]')).toBeNull()
    expect(screen.getByText(FRASE)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Aceptar pedido$/ })).toBeTruthy()
  })

  it('lo que se valida es el pago (prepago con captura): no manda llamar', () => {
    abrir(pedido({ payment: 'prepaid', proofAttempt: 1 }), { proofUrl: 'https://x/c.jpg' })
    expect(screen.getByRole('button', { name: /Confirmar pago$/ })).toBeTruthy()
    sinLlamada()
  })

  it.each([
    ['por aceptar', { status: 'pending_acceptance', state: 'pending_acceptance' }],
    [
      'recojo con el cliente delante',
      {
        status: 'pending_acceptance',
        state: 'pending_acceptance',
        method: 'pickup',
        pickupTiming: 'now',
        riskFlags: { resolvedAtCounter: true },
      },
    ],
    [
      'esperando el pago',
      { status: 'awaiting_payment', state: 'awaiting_payment', payment: 'prepaid' },
    ],
    ['en cocina', { status: 'preparing', state: 'cooking' }],
    ['entregado', { status: 'delivered', state: 'delivered' }],
  ] as [string, Partial<OrderVM>][])('%s: no manda llamar', (_, over) => {
    abrir(pedido({ requiresValidation: true, ...over }))
    sinLlamada()
  })

  it('mientras carga, tampoco', () => {
    abrir(pedido(), { isLoadingActions: true })
    sinLlamada()
  })
})
