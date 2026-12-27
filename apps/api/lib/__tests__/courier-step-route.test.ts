/**
 * POST /driver/courier-orders/{id}/step: lo que el motorizado veía al tocar (`expectedAcceptedAt`, 0313) llega a la base
 * tal cual, y sin él la llamada es la de siempre. Sin base: el cliente de servicio y la autenticación se simulan.
 */
import { beforeEach, expect, it, vi } from 'vitest'

const rpc = vi.fn()
vi.mock('@/lib/http/auth', () => ({ requireRole: async () => ({ user: { id: 'user-a' } }) }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ rpc }) }))

import { POST } from '../../app/api/v1/driver/courier-orders/[id]/step/route'

const VISTO = '2026-12-26T20:15:30.123456+00:00'
const pide = (body: unknown) =>
  POST(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: 'c1' }),
  })

beforeEach(() => {
  rpc.mockReset()
  rpc.mockResolvedValue({ data: { id: 'c1', status: 'requested' }, error: null })
})

it('manda el expectedAcceptedAt sin recortarle decimales', async () => {
  expect((await pide({ step: 'release', expectedAcceptedAt: VISTO })).status).toBe(200)
  expect(rpc.mock.calls[0]?.[1]).toMatchObject({ p_step: 'release', p_expected_accepted_at: VISTO })
})

it('una app anterior no lo manda: la llamada no lleva el parámetro', async () => {
  expect((await pide({ step: 'release' })).status).toBe(200)
  expect(rpc.mock.calls[0]?.[1]).not.toHaveProperty('p_expected_accepted_at')
})

it('si no es una fecha, se rechaza', async () => {
  expect((await pide({ step: 'release', expectedAcceptedAt: 'ayer' })).status).toBe(422)
  expect(rpc).not.toHaveBeenCalled()
})

it('el viaje ya es otro: 409 y le dice que actualice', async () => {
  rpc.mockResolvedValue({
    data: null,
    error: { code: 'P0001', message: 'courier_invalid_transition' },
  })
  const res = await pide({ step: 'release', expectedAcceptedAt: VISTO })
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({
    detail: 'Esta entrega cambió de estado. Actualiza la pantalla.',
  })
})
