// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Revisión ajena de la R1 (lote D), puntos menores sobre la cola sin conexión y su dueño:
 *
 * 2. Al arrancar, `useOnline` intentaba vaciar la cola antes de saber de quién es la sesión, así que no salía nada
 *    hasta el siguiente sondeo. Ahora se vacía en cuanto el dueño pasa a no nulo.
 * 3. Sin dueño conocido no se encola: se toma el `user.id` de la sesión de Supabase en ese momento, y sin sesión se
 *    lanza el error para que la interfaz lo diga.
 * 4. El estado optimista solo se aplica si su transición pendiente es del dueño actual.
 */

const post = vi.fn<(path: string, body: unknown, key?: string) => Promise<unknown>>()
vi.mock('../api', () => ({
  apiWithToken: () => ({ post: (...a: [string, unknown, string?]) => post(...a) }),
}))

/** La sesión de Supabase: la fijada a mano o, si no, la de `session-scope` en ese momento. */
let sesion: { user: { id: string } } | null = null
vi.mock('../supabase/client', async () => {
  const { sessionOwner } = await import('../session-scope')
  return {
    getSupabaseBrowser: () => ({
      auth: {
        getSession: async () => {
          const id = sessionOwner()
          return { data: { session: sesion ?? (id ? { user: { id } } : null) } }
        },
      },
    }),
  }
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('../session-scope')
const { postTransition } = await import('../transitions')
const { getOptimistic, peekAll } = await import('../offline-queue')
const { useOnline } = await import('@/hooks/use-online')

async function encolaSinSenal(orderId: string, action = 'deliver') {
  post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  return postTransition(orderId, action, { paymentReal: 'paid_yape' })
}

beforeEach(() => {
  localStorage.clear()
  post.mockReset()
  sesion = null
  resetSessionScopeForTests()
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('2 · al arrancar, la cola sale en cuanto se sabe el dueño', () => {
  it('con la sesión aún sin resolver no envía; al resolverse el dueño, envía lo suyo', async () => {
    bindSessionOwner('driver-a')
    await encolaSinSenal('order-a')
    bindSessionOwner(null)
    post.mockReset()
    post.mockResolvedValue({})

    renderHook(() => useOnline())
    await act(async () => {})
    expect(post).not.toHaveBeenCalled()

    await act(async () => bindSessionOwner('driver-a'))
    expect(post).toHaveBeenCalledTimes(1)
    expect(peekAll()).toEqual([])
  })
})

describe('3 · sin dueño conocido no se encola sin dueño', () => {
  it('toma el user.id de la sesión de Supabase en ese momento', async () => {
    sesion = { user: { id: 'driver-a' } }
    expect(await encolaSinSenal('order-a')).toBe('queued')
    expect(peekAll()).toEqual([
      expect.objectContaining({ orderId: 'order-a', ownerId: 'driver-a' }),
    ])
  })

  it('sin sesión lanza el error y no encola nada', async () => {
    await expect(encolaSinSenal('order-a', 'pickup')).rejects.toThrow('Failed to fetch')
    expect(peekAll()).toEqual([])
    expect(getOptimistic()).toEqual({})
  })

  // CAX-D-004: es dinero cobrado. Se queda sin dueño hasta que el servidor diga de quién es.
  it('sin sesión, una entrega se conserva sin dueño y no se pinta como hecha', async () => {
    expect(await encolaSinSenal('order-a', 'deliver')).toBe('queued')
    expect(peekAll()).toEqual([expect.objectContaining({ orderId: 'order-a', action: 'deliver' })])
    expect(peekAll()[0]?.ownerId).toBeUndefined()
    expect(getOptimistic()).toEqual({})
  })
})

describe('4 · el optimista solo se aplica al dueño de su transición', () => {
  // M1: un pedido reasignado que tienen encolado A y B. Cada uno ve SU optimista, no el del otro.
  it('mismo pedido encolado por A y por B: cada uno ve su estado', async () => {
    bindSessionOwner('driver-a')
    await encolaSinSenal('order-x', 'deliver')
    bindSessionOwner(null)
    bindSessionOwner('driver-b')
    await encolaSinSenal('order-x', 'pickup')
    expect(getOptimistic()).toEqual({ 'order-x': 'picked_up' })

    bindSessionOwner(null)
    bindSessionOwner('driver-a')
    expect(getOptimistic()).toEqual({ 'order-x': 'delivered' })
  })

  it('lo de A no pinta el board de B, y vuelve a aplicarse cuando A entra', async () => {
    bindSessionOwner('driver-a')
    await encolaSinSenal('order-a')
    expect(getOptimistic()).toEqual({ 'order-a': 'delivered' })

    bindSessionOwner(null)
    expect(getOptimistic()).toEqual({})
    bindSessionOwner('driver-b')
    expect(getOptimistic()).toEqual({})

    bindSessionOwner(null)
    bindSessionOwner('driver-a')
    expect(getOptimistic()).toEqual({ 'order-a': 'delivered' })
  })
})
