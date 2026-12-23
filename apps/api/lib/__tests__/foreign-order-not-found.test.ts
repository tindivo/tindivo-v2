/**
 * Un pedido ajeno responde el mismo 404 que uno inexistente al validar, pedir validación, corregir, extender la
 * preparación, avisar el recojo y reclamar cobertura (negocio) y al cancelar (cliente): la regla de CAX-003
 * (`Docs/planes/movil/contrato-rest.md`). `validate_order` mira
 * el estado antes que el dueño y las demás distinguen «No autorizado», así que la ruta comprueba la propiedad
 * antes de llamarlas.
 * Sin base: se simulan la autenticación y PostgREST. Contra la base: `foreign-order-not-found.integration.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ME = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const MINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const FOREIGN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const MISSING = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

/** Los pedidos que hay, con las columnas por las que filtra cada ruta. */
const ORDERS: Record<string, string>[] = [
  { id: MINE, customer_user_id: ME, 'businesses.user_id': ME },
  { id: FOREIGN, customer_user_id: OTHER, 'businesses.user_id': OTHER },
]
type Reply = { data: unknown; error: { code: string; message: string } | null }
const state: { rpc: string[]; reply: Reply | null } = { rpc: [], reply: null }

vi.mock('@/lib/http/auth', () => ({ requireRole: async () => ({ user: { id: ME } }) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from() {
      const filters: [string, string][] = []
      const builder = {
        select: () => builder,
        eq: (column: string, value: string) => {
          filters.push([column, value])
          return builder
        },
        maybeSingle: async () => ({
          data: ORDERS.find((o) => filters.every(([c, v]) => o[c] === v)) ?? null,
          error: null,
        }),
        // La clave de idempotencia de la reclamación: siempre nueva.
        upsert: () => ({ select: async () => ({ data: [{ key: 'k' }], error: null }) }),
        update: () => builder,
        delete: () => builder,
      }
      return builder
    },
    // Lo que responde la base (0038, 0225, 0169, 0019 y 0221).
    rpc: async (name: string, args: { p_order_id: string }): Promise<Reply> => {
      state.rpc.push(name)
      if (args.p_order_id === MISSING)
        return { data: null, error: { code: 'P0002', message: 'Pedido no existe' } }
      if (state.reply) return state.reply
      if (name === 'create_fraud_claim')
        return args.p_order_id === MINE
          ? { data: { id: 'reclamo' }, error: null }
          : { data: null, error: { code: '42501', message: 'Pedido de otro negocio' } }
      if (name === 'validate_order')
        return { data: { ok: false, status: 'preparing' }, error: null }
      const message = 'No autorizado sobre este pedido'
      return { data: null, error: { code: 'P0001', message } }
    },
  }),
}))

import { POST as claimFraud } from '../../app/api/v1/business/fraud-claims/route'
import { POST as extendPrep } from '../../app/api/v1/business/orders/[id]/extend-prep/route'
import { POST as notifyPickup } from '../../app/api/v1/business/orders/[id]/notify-pickup/route'
import { POST as requestValidation } from '../../app/api/v1/business/orders/[id]/request-validation/route'
import { PATCH as editOrder } from '../../app/api/v1/business/orders/[id]/route'
import { POST as validate } from '../../app/api/v1/business/orders/[id]/validate/route'
import { POST as cancel } from '../../app/api/v1/customer/orders/[id]/cancel/route'

/** Un cuerpo que vale para todas las rutas: cada una toma lo suyo. La reclamación lleva el pedido en el cuerpo. */
const bodyFor = (orderId: string) =>
  JSON.stringify({
    pass: true,
    expectedUpdatedAt: '2026-12-23T00:00:00Z',
    totalAmount: 30,
    paymentIntent: 'pending_cash',
    orderId,
    amount: 30,
    reason: 'No pagó',
  })

async function call(route: typeof validate, id: string) {
  const res = await route(
    new Request('http://localhost/x', {
      method: 'POST',
      headers: { 'idempotency-key': crypto.randomUUID() },
      body: bodyFor(id),
    }),
    { params: Promise.resolve({ id }) },
  )
  const { requestId: _r, ...body } = (await res.json()) as Record<string, unknown>
  return { status: res.status, body }
}

beforeEach(() => {
  state.rpc = []
  state.reply = null
})

describe.each([
  ['POST /business/orders/{id}/validate', validate],
  ['POST /business/orders/{id}/request-validation', requestValidation],
  ['PATCH /business/orders/{id}', editOrder],
  ['POST /business/orders/{id}/extend-prep', extendPrep],
  ['POST /business/orders/{id}/notify-pickup', notifyPickup],
  ['POST /business/fraud-claims', claimFraud],
  ['POST /customer/orders/{id}/cancel', cancel],
])('%s', (_name, route) => {
  it('un pedido ajeno responde lo mismo que uno inexistente y no llega a la función', async () => {
    const foreign = await call(route, FOREIGN)
    expect(foreign.status).toBe(404)
    expect(foreign.body).toMatchObject({ code: 'not_found' })
    expect(state.rpc).toEqual([])
    expect(foreign).toEqual(await call(route, MISSING))
  })
})

describe('el dueño sigue viendo lo mismo', () => {
  it('reclamar cobertura de su pedido llega a la función', async () => {
    expect(await call(claimFraud, MINE)).toEqual({ status: 200, body: { data: { id: 'reclamo' } } })
    expect(state.rpc).toEqual(['create_fraud_claim'])
  })

  it('validar un pedido que ya avanzó devuelve su estado', async () => {
    expect(await call(validate, MINE)).toEqual({
      status: 200,
      body: { data: { ok: false, status: 'preparing' } },
    })
  })

  it.each([
    ['extender', extendPrep, 'extend_order_prep', 'Ya alcanzaste el máximo de extensiones'],
    [
      'avisar',
      notifyPickup,
      'mark_pickup_notified',
      'El pedido todavia no esta listo para recoger',
    ],
  ])('%s fuera de tiempo sigue siendo 409 con el motivo', async (_name, route, rpc, message) => {
    state.reply = { data: null, error: { code: 'P0001', message } }
    expect(await call(route, MINE)).toMatchObject({
      status: 409,
      body: { code: 'invalid_state_transition', detail: message },
    })
    expect(state.rpc).toEqual([rpc])
  })

  it('cancelar tarde sigue siendo 409 order_not_cancellable con el motivo', async () => {
    const message = 'Tu pedido ya fue aceptado por el restaurante y no puede cancelarse'
    state.reply = { data: null, error: { code: 'P0001', message } }
    expect(await call(cancel, MINE)).toMatchObject({
      status: 409,
      body: { code: 'order_not_cancellable', detail: message },
    })
  })
})
