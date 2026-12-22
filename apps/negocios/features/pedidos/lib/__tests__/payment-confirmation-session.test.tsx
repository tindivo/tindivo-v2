// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type DetailActions, DetailScreen } from '@/components/dashboard/pedido-detail'
import type { OrderVM } from '@/lib/orders/view-model'
import { bindSessionOwner } from '@/lib/session-scope'
import { signOutDevice } from '@/lib/sign-out'
import {
  beginConfirmation,
  confirmationOutcome,
  rememberConfirmation,
  resetConfirmationMemoryForTests,
} from '../payment-confirmation-memory'

/**
 * D-005 (R1 de la versión final, lote D), lado del negocio: la memoria de «Sí, me llegó» era un mapa global por
 * pedido y cerrar sesión no lo limpiaba. La cajera siguiente, sin recargar, heredaba lo que el servidor le había
 * respondido a la anterior, y una respuesta en vuelo de la sesión anterior se apuntaba en la nueva.
 */

let soltarSesion: () => void = () => {}
vi.mock('@tindivo/supabase', () => ({
  signOutLocal: () =>
    new Promise<{ error: null }>((resolve) => {
      soltarSesion = () => resolve({ error: null })
    }),
}))
vi.mock('@tindivo/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tindivo/ui')>()),
  unsubscribeFromPush: async () => 'ok',
}))
vi.mock('@/hooks/use-push-status', () => ({ olvidarApagado: () => {} }))
vi.mock('@/lib/api', () => ({ api: { request: vi.fn() } }))
vi.mock('@/lib/supabase/client', () => ({ getSupabaseBrowser: () => ({}) }))
vi.mock('@/features/pedidos/lib/proof-url', () => ({ getProofUrl: async () => null }))

beforeEach(() => {
  bindSessionOwner('cajera-a')
})
afterEach(() => {
  cleanup()
  resetConfirmationMemoryForTests()
  bindSessionOwner(null)
})

describe('D-005 · memoria de confirmaciones por cuenta y sesión', () => {
  it('A → sin sesión → B: B no hereda lo confirmado por A ni lo que A dejó en vuelo', () => {
    rememberConfirmation('row-1', 'confirmed', 1)
    const enVuelo = beginConfirmation('row-2', 1)

    bindSessionOwner(null)
    expect(confirmationOutcome('row-1')).toBeUndefined()
    bindSessionOwner('cajera-b')
    enVuelo('confirmed')

    expect(confirmationOutcome('row-1')).toBeUndefined()
    expect(confirmationOutcome('row-2')).toBeUndefined()
  })

  it('A → nueva sesión de A (cerrar sesión con el botón): la memoria se vacía y lo que quedó en vuelo no se aplica', async () => {
    rememberConfirmation('row-1', 'uncertain', 1)
    const enVuelo = beginConfirmation('row-2', 1)

    const saliendo = signOutDevice()
    // Antes de que la red termine de cerrar la sesión, ya no queda nada de A.
    await act(async () => {})
    expect(confirmationOutcome('row-1')).toBeUndefined()
    enVuelo('confirmed')
    expect(confirmationOutcome('row-2')).toBeUndefined()
    soltarSesion()
    await saliendo

    bindSessionOwner(null)
    bindSessionOwner('cajera-a')
    expect(confirmationOutcome('row-1')).toBeUndefined()
    expect(confirmationOutcome('row-2')).toBeUndefined()
  })

  it('el detalle: la respuesta de «Sí, me llegó» que llega con otra sesión dentro no se apunta', async () => {
    let responder!: (r: 'confirmed') => void
    const acts = new Proxy(
      {
        onConfirmDeliveryPayment: () =>
          new Promise<'confirmed'>((res) => {
            responder = res
          }),
      },
      { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => {}) },
    ) as unknown as DetailActions
    const order = {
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
      proofStatus: null,
      proofUrl: null,
      proofAttempt: 0,
    } as unknown as OrderVM
    render(
      <DetailScreen
        order={order}
        items={[]}
        proofUrl={null}
        paymentQrs={[]}
        busy={false}
        actions={acts}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Ya me llegó el pago' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, me llegó' }))

    act(() => bindSessionOwner(null))
    act(() => bindSessionOwner('cajera-b'))
    await act(async () => responder('confirmed'))

    expect(confirmationOutcome('row-a')).toBeUndefined()
  })
})
