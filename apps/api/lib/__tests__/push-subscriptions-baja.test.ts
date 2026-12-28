import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Qué tabla no se deja borrar. */
const db = vi.hoisted(() => ({ falla: '' }))
vi.mock('@/lib/http/auth', () => ({ requireUser: async () => ({ user: { id: 'u1' } }) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (tabla: string) => {
      const error = tabla === db.falla ? { message: 'sin conexión' } : null
      const q: Record<string, unknown> = {}
      Object.assign(q, { delete: () => q, select: () => q })
      q.eq = () => Object.assign(Promise.resolve({ data: [], error }), { select: q.fin })
      q.fin = async () => ({ data: [], error })
      return q
    },
  }),
}))

/** La web dice «no pudimos apagar los avisos en todos tus equipos» con esto: un éxito falso la dejaría callada. */
describe('dar de baja los avisos de todos los equipos', () => {
  beforeEach(() => vi.resetModules())
  it.each([
    ['ninguna', 200],
    ['push_subscriptions', 500],
    ['push_devices', 500],
  ])('la tabla que falla al borrar es %s: %i', async (tabla, status) => {
    db.falla = tabla
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const { DELETE } = await import('../../app/api/v1/push/subscriptions/route')
    const res = await DELETE(
      new Request('http://localhost:3001/api/v1/push/subscriptions', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ all: true }),
      }),
    )
    vi.restoreAllMocks()
    expect(res.status).toBe(status)
  })
})
