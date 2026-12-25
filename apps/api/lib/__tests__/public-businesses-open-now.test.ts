/**
 * `is_open_now` de un negocio SIN horario (C2-005): crear un pedido ahí responde 409 si nadie confirmó el día, así que
 * la lista no puede decir que está abierto. Sin base: se simula PostgREST.
 */
import { beforeEach, expect, it, vi } from 'vitest'

const state: { confirmed: string[] | null; capability: string } = {
  confirmed: [],
  capability: 'full',
}

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    rpc: async () => ({ data: '2026-12-25', error: null }),
    from(table: string) {
      const reply = () => {
        if (table === 'businesses')
          return {
            data: [{ id: 'b1', name: 'Uno', primary_capability: state.capability }],
            error: null,
          }
        if (table === 'business_schedule') return { data: [], error: null }
        return state.confirmed === null
          ? { data: null, error: { message: 'caída' } }
          : { data: state.confirmed.map((business_id) => ({ business_id })), error: null }
      }
      const builder: Record<string, unknown> = {
        // biome-ignore lint/suspicious/noThenProperty: así se espera a un constructor de PostgREST
        then: (ok: (v: unknown) => unknown) => Promise.resolve(reply()).then(ok),
      }
      for (const m of ['select', 'eq', 'in', 'order']) builder[m] = () => builder
      return builder
    },
  }),
}))

import { GET } from '../../app/api/v1/public/businesses/route'

const isOpenNow = async () => {
  const res = await GET(new Request('http://localhost/api/v1/public/businesses'))
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: { is_open_now: boolean | null }[] }).data[0]?.is_open_now
}

beforeEach(() => {
  state.confirmed = []
  state.capability = 'full'
})

it('sin horario y sin confirmar el día: cerrado', async () => {
  expect(await isOpenNow()).toBe(false)
})

it('sin horario y confirmado: sin insignia, como siempre abierto', async () => {
  state.confirmed = ['b1']
  expect(await isOpenNow()).toBeNull()
})

it('si no se pudo leer la confirmación, no se cierra a nadie', async () => {
  state.confirmed = null
  expect(await isOpenNow()).toBeNull()
})

it('el modo catálogo no toma pedidos: no se marca cerrado', async () => {
  state.capability = 'catalog_only'
  expect(await isOpenNow()).toBeNull()
})
