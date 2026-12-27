/**
 * GET /customer/orders/attempts/{key} cuando la lectura del registro FALLA: la ruta
 * no puede afirmar `not_found` (no comprobó nada). Responde `unknown`.
 * Sin base: el cliente de servicio y la autenticación se simulan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Resultado = { data: unknown; error: unknown }
const USUARIO = '11111111-1111-4111-8111-111111111111'
const estado: { respuestas: Record<string, Resultado>; filtros: string[] } = {
  respuestas: {},
  filtros: [],
}

vi.mock('@/lib/http/auth', () => ({
  requireRole: async () => ({ user: { id: '11111111-1111-4111-8111-111111111111' } }),
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from(tabla: string) {
      const builder = {
        select: () => builder,
        eq: (columna: string, valor: unknown) => {
          estado.filtros.push(`${tabla}.${columna}=${valor}`)
          return builder
        },
        maybeSingle: async () => estado.respuestas[tabla],
      }
      return builder
    },
  }),
}))

import { GET } from '../../app/api/v1/customer/orders/attempts/[key]/route'

const KEY = '22222222-2222-4222-8222-222222222222'
const FALLO = { data: null, error: { code: '57014', message: 'timeout' } }
const SIN_FILA = { data: null, error: null }

async function consultar() {
  const res = await GET(new Request(`http://localhost/api/v1/customer/orders/attempts/${KEY}`), {
    params: Promise.resolve({ key: KEY }),
  })
  return { res, body: await res.json() }
}

describe('intentos · el estado del pedido creado', () => {
  const PEDIDO = '33333333-3333-4333-8333-333333333333'
  const CREADO = {
    data: {
      request_hash: 'h',
      response: { id: PEDIDO, shortId: 'ABCD2345' },
      resource_id: PEDIDO,
      expires_at: '2999-01-01T00:00:00Z',
    },
    error: null,
  }

  beforeEach(() => {
    estado.filtros = []
  })

  it('manda el estado de ahora, leído siempre con el usuario del token', async () => {
    estado.respuestas = {
      creation_idempotency: CREADO,
      idempotency_keys: SIN_FILA,
      orders: { data: { short_id: 'ABCD2345', status: 'delivered' }, error: null },
    }
    const { body } = await consultar()
    expect(body.data).toEqual({
      state: 'created',
      order: { id: PEDIDO, shortId: 'ABCD2345', status: 'delivered' },
    })
    expect(estado.filtros).toContain(`orders.customer_user_id=${USUARIO}`)
  })

  it.each([
    ['falla', FALLO],
    ['no encuentra el pedido', SIN_FILA],
  ])('si la lectura del pedido %s, sigue siendo created pero sin inventar un estado', async (_, orders) => {
    estado.respuestas = { creation_idempotency: CREADO, idempotency_keys: SIN_FILA, orders }
    const { body } = await consultar()
    expect(body.data).toEqual({ state: 'created', order: { id: PEDIDO, shortId: 'ABCD2345' } })
  })
})

describe('intentos · la lectura del registro falla', () => {
  beforeEach(() => {
    estado.respuestas = {}
  })

  it('falla la tabla nueva: 200 unknown, nunca not_found', async () => {
    estado.respuestas = { creation_idempotency: FALLO, idempotency_keys: SIN_FILA }
    const { res, body } = await consultar()
    expect(res.status).toBe(200)
    expect(body.data).toEqual({ state: 'unknown', order: null })
  })

  it('falla la legada: 200 unknown, nunca not_found', async () => {
    estado.respuestas = { creation_idempotency: SIN_FILA, idempotency_keys: FALLO }
    const { res, body } = await consultar()
    expect(res.status).toBe(200)
    expect(body.data).toEqual({ state: 'unknown', order: null })
  })

  it('control: sin fallo y sin filas sigue siendo not_found', async () => {
    estado.respuestas = { creation_idempotency: SIN_FILA, idempotency_keys: SIN_FILA }
    const { body } = await consultar()
    expect(body.data).toEqual({ state: 'not_found', order: null })
  })
})
