import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `advanceOrder` devuelve lo que dijo la transición (segunda pasada de la revisión ajena del lote D, punto 1): con
 * `'stale'` la sesión cambió mientras se enviaba, el parche de la tarjeta se suelta sin pedir la verdad y el gesto no
 * pasa a hecho.
 */

const hold = vi.fn()
const release = vi.fn(async (_id: string, _reload?: boolean) => {})
vi.mock('@/hooks/use-driver-orders', () => ({
  holdOrderPatch: (...a: [string, unknown]) => hold(...a),
  releaseOrderPatch: (id: string, reload?: boolean) => release(id, reload),
}))
vi.mock('@/lib/orders/detail-cache', () => ({ invalidateOrderDetail: vi.fn() }))
const postTransition = vi.fn(async (..._a: unknown[]): Promise<string> => 'ok')
vi.mock('@/lib/transitions', () => ({
  captureTouch: () => ({ epoch: 0, owner: null }),
  postTransition: (...a: unknown[]) => postTransition(...a),
}))

const { advanceOrder } = await import('../advance')

beforeEach(() => {
  hold.mockClear()
  release.mockClear()
})

describe('advanceOrder · devuelve el resultado', () => {
  it.each(['ok', 'queued', 'stale'] as const)('con «%s» lo devuelve tal cual', async (r) => {
    postTransition.mockResolvedValueOnce(r)
    expect(await advanceOrder('o1', 'arrived', { status: 'waiting_at_restaurant' })).toBe(r)
  })

  it('con «stale» suelta el parche sin pedir la verdad', async () => {
    postTransition.mockResolvedValueOnce('stale')
    await advanceOrder('o1', 'arrived', { status: 'waiting_at_restaurant' })
    expect(release).toHaveBeenCalledWith('o1', false)
  })
})
