/**
 * GET /business/orders/attempts/{key} cuando una lectura FALLA: nunca se afirma `not_found` ni se inventa un estado, porque
 * el panel decide con eso si puede salir otro pedido (CAX-D-006). Sin base: se simulan el cliente de servicio y la sesión.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const NEGOCIO = '11111111-1111-4111-8111-111111111111'
const KEY = '22222222-2222-4222-8222-222222222222'
const PEDIDO = '33333333-3333-4333-8333-333333333333'

type Resultado = { data: unknown; error: unknown }
const FALLO: Resultado = { data: null, error: { code: '57014', message: 'timeout' } }
const SIN_FILA: Resultado = { data: null, error: null }
const base = vi.hoisted(() => ({
  respuestas: {} as Record<string, { data: unknown; error: unknown }>,
  filtros: [] as string[],
}))

vi.mock('@/lib/http/auth', () => ({
  requireRole: async (_req: Request, rol: string) => {
    base.filtros.push(`rol=${rol}`)
    return { user: { id: '11111111-1111-4111-8111-111111111111' } }
  },
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from(tabla: string) {
      const builder = {
        select: () => builder,
        eq: (columna: string, valor: unknown) => {
          base.filtros.push(`${tabla}.${columna}=${valor}`)
          return builder
        },
        maybeSingle: async () => base.respuestas[tabla],
      }
      return builder
    },
  }),
}))

import { GET } from '../../app/api/v1/business/orders/attempts/[key]/route'

const creada = (response: unknown, resource_id: string | null = PEDIDO): Resultado => ({
  data: { request_hash: 'h', response, resource_id, expires_at: '2999-01-01T00:00:00Z' },
  error: null,
})

async function consultar(respuestas: Record<string, Resultado>) {
  base.respuestas = { idempotency_keys: SIN_FILA, ...respuestas }
  const res = await GET(new Request(`http://localhost/api/v1/business/orders/attempts/${KEY}`), {
    params: Promise.resolve({ key: KEY }),
  })
  expect(res.status).toBe(200)
  return (await res.json()).data
}

beforeEach(() => {
  base.filtros = []
})

describe('GET /business/orders/attempts/{key}', () => {
  it('lee solo las claves y los pedidos del negocio de la sesión', async () => {
    const data = await consultar({
      creation_idempotency: creada({ shortId: 'ABCD2345' }),
      orders: { data: { short_id: 'ABCD2345', status: 'accepted' }, error: null },
    })
    expect(data).toEqual({
      state: 'created',
      order: { id: PEDIDO, shortId: 'ABCD2345', status: 'accepted' },
    })
    expect(base.filtros).toEqual(
      expect.arrayContaining([
        'rol=business',
        `creation_idempotency.user_id=${NEGOCIO}`,
        'creation_idempotency.scope=create_manual_order',
        `orders.businesses.user_id=${NEGOCIO}`,
      ]),
    )
  })

  it.each([
    ['la tabla de claves', { creation_idempotency: FALLO }],
    ['la tabla antigua', { creation_idempotency: SIN_FILA, idempotency_keys: FALLO }],
  ])('falla %s: no se sabe', async (_c, respuestas) => {
    expect(await consultar(respuestas)).toEqual({ state: 'unknown', order: null })
  })

  it('no se pudo leer el pedido: existe, y no se dice cómo está', async () => {
    const creation_idempotency = creada({ shortId: 'ABCD2345' })
    expect(await consultar({ creation_idempotency, orders: FALLO })).toEqual({
      state: 'created',
      order: { id: PEDIDO, shortId: 'ABCD2345' },
    })
    expect(await consultar({ creation_idempotency: creada({}), orders: FALLO })).toEqual({
      state: 'created',
      order: null,
    })
    expect(await consultar({ creation_idempotency: creada(null, null) })).toEqual({
      state: 'created',
      order: null,
    })
  })

  it('un aviso no es un pedido creado', async () => {
    expect(
      await consultar({ creation_idempotency: creada({ notice: { named: [], orders: [] } }) }),
    ).toEqual({ state: 'notice', order: null })
  })

  it('sin fila, no consta', async () => {
    expect(await consultar({ creation_idempotency: SIN_FILA })).toEqual({
      state: 'not_found',
      order: null,
    })
  })
})
