// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApiError } from '@tindivo/api-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Hallazgo A de la revisión de la versión final: una entrega encolada sin señal que el servidor niega al reconectar
 * ya no se pierde en silencio. El motorizado ve un aviso que no se va solo, con el número del pedido y el texto que
 * mandó el servidor, hasta que él lo cierra; y sigue ahí si la app se recarga.
 */

const post = vi.fn<(path: string, body: unknown, key?: string) => Promise<unknown>>()
vi.mock('@/lib/api', () => ({
  apiWithToken: () => ({
    post: (...a: [string, unknown, string?]) => post(...a),
    // Tras una negativa se consulta el pedido: sigue recogido.
    get: async () => ({ data: { isPreview: false, order: { status: 'picked_up' } } }),
  }),
}))
// La sesión de Supabase es la que tenga `session-scope` en cada momento (el token es el `user.id`): la cola firma
// con una lectura de sesión cuyo dueño coincide con el del elemento (D-005).
vi.mock('@/lib/supabase/client', async () => {
  const { sessionOwner } = await import('@/lib/session-scope')
  return {
    getSupabaseBrowser: () => ({
      auth: {
        getSession: async () => {
          const id = sessionOwner()
          return { data: { session: id ? { user: { id }, access_token: id } : null } }
        },
      },
    }),
  }
})

const { flushQueue, postTransition } = await import('@/lib/transitions')
const { listDiscardedDeliveries, resetDiscardedDeliveriesMemoryForTests } = await import(
  '@/lib/discarded-deliveries'
)
const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { DiscardedDeliveriesNotice } = await import('../discarded-deliveries-notice')

/** El `RAISE` de la 0303 tal cual: el API lo manda como `detail` del Problem Details. */
const DETALLE_0303 = 'El restaurante ya confirmó el pago por Yape o Plin: entrega sin cobrar'

function rechazoDeGuardia() {
  return new ApiError({
    type: 'about:blank',
    title: 'invalid_state_transition',
    status: 409,
    code: 'invalid_state_transition',
    detail: DETALLE_0303,
  })
}

async function entregaNegadaAlReconectar(orderId: string, shortId: string) {
  post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await postTransition(orderId, 'deliver', { paymentReal: 'paid_cash' }, { shortId })
  post.mockRejectedValueOnce(rechazoDeGuardia())
  await flushQueue()
}

beforeEach(() => {
  localStorage.clear()
  post.mockReset()
  // El aviso es de la cuenta con sesión (D-005): aquí, la del motorizado que encoló la entrega.
  bindSessionOwner('driver-a')
})
afterEach(() => {
  cleanup()
  resetDiscardedDeliveriesMemoryForTests()
  resetSessionScopeForTests()
})

describe('aviso de entregas que el servidor no registró', () => {
  it('al recibir el 4xx aparece el aviso con el número del pedido y el texto real del servidor', async () => {
    render(<DiscardedDeliveriesNotice />)
    expect(screen.queryByRole('alert')).toBeNull()

    await act(() => entregaNegadaAlReconectar('order-1', 'ABCD2345'))

    const aviso = screen.getByRole('alert')
    expect(aviso.textContent).toContain(`Tu entrega de #ABCD2345 no se registró: ${DETALLE_0303}`)
    // Guardado en el teléfono: no hace falta advertir que se borra al cerrar la app.
    expect(screen.queryByText(/se borra si cierras la app/)).toBeNull()
  })

  it('no se va solo: sigue tras volver a montar (recarga) y solo se quita al cerrarlo', async () => {
    await entregaNegadaAlReconectar('order-1', 'ABCD2345')

    const primero = render(<DiscardedDeliveriesNotice />)
    expect(screen.getByRole('alert').textContent).toContain('#ABCD2345')
    primero.unmount()

    render(<DiscardedDeliveriesNotice />)
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar aviso de la entrega #ABCD2345' }))

    expect(screen.queryByRole('alert')).toBeNull()
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('cada entrega negada tiene su propio aviso; cerrar uno no borra el otro', async () => {
    await entregaNegadaAlReconectar('order-1', 'ABCD2345')
    await entregaNegadaAlReconectar('order-2', 'WXYZ6789')
    render(<DiscardedDeliveriesNotice />)

    expect(screen.getAllByRole('alert')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar aviso de la entrega #ABCD2345' }))

    const quedan = screen.getAllByRole('alert')
    expect(quedan).toHaveLength(1)
    expect(quedan[0]?.textContent).toContain('#WXYZ6789')
  })

  it('una acción que no es la entrega se sigue descartando sin aviso', async () => {
    render(<DiscardedDeliveriesNotice />)
    post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await postTransition('order-3', 'pickup', {})
    post.mockRejectedValueOnce(rechazoDeGuardia())
    await act(() => flushQueue())

    expect(screen.queryByRole('alert')).toBeNull()
  })
})
