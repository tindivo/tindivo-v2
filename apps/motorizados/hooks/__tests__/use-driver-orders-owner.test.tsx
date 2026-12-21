// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Revisión del delta (M2): el board cruza los pedidos con el estado optimista de la cola, y ese estado solo se aplica
 * al dueño de la sesión. Al arrancar, el dueño aún no se sabe: cuando se conoce, el board tiene que recombinar sin
 * esperar al siguiente refetch.
 */

const filas = [
  {
    id: 'o1',
    short_id: 'ABCD2345',
    status: 'waiting_at_restaurant',
    order_amount: '20',
    delivery_fee: '5',
    client_pays_with: null,
    change_to_give: null,
    created_at: '2026-12-20T00:00:00Z',
    driver_id: 'drv-a',
    business_id: 'b1',
  },
]

const canal = { on: () => canal, subscribe: () => canal }
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'driver-a' } } } }) },
    from: (tabla: string) =>
      tabla === 'orders'
        ? {
            select: () => ({
              order: () => ({ limit: async () => ({ data: filas, error: null }) }),
            }),
          }
        : {
            select: () => ({
              maybeSingle: async () => ({ data: { id: 'drv-a', full_name: 'A' } }),
            }),
          },
    rpc: async () => ({ data: [] }),
    channel: () => canal,
    removeChannel: async () => {},
  }),
}))
const post = vi.fn<(path: string, body: unknown, key?: string) => Promise<unknown>>()
vi.mock('@/lib/api', () => ({
  apiWithToken: () => ({ post: (...a: [string, unknown, string?]) => post(...a) }),
}))

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { postTransition } = await import('@/lib/transitions')
const { useDriverOrders } = await import('../use-driver-orders')

afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
  localStorage.clear()
})

describe('useDriverOrders · el optimista se aplica cuando se conoce el dueño', () => {
  it('con el dueño aún sin resolver el board va con el estado real; al resolverse, con el optimista', async () => {
    bindSessionOwner('driver-a')
    post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await postTransition('o1', 'pickup', {})).toBe('queued')
    bindSessionOwner(null)

    const { result } = renderHook(() => useDriverOrders(Date.parse('2026-12-20T00:10:00Z')))
    await waitFor(() => expect(result.current.orders).toHaveLength(1))
    expect(result.current.orders[0]?.status).toBe('waiting_at_restaurant')

    await act(async () => bindSessionOwner('driver-a'))
    expect(result.current.orders[0]?.status).toBe('picked_up')
  })
})
