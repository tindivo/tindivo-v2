/**
 * Validar, extender la preparación, avisar el recojo y reclamar cobertura (negocio) y cancelar (cliente) un pedido ajeno responde el mismo
 * 404 que uno inexistente (misma clase que CAX-003), por la capa HTTP real: handler + JWT de usuarios del seed e2e + base local.
 *
 * QUÉ AMARRA
 *  · V1 · validar un pedido de otro negocio, en cualquier estado: antes, 200 con su estado real o 403.
 *  · V2 · el dueño no cambia: valida, y si el pedido ya avanzó recibe 200 con `ok: false` y su estado.
 *  · P1, M1 · pedir validación o corregir un pedido de otro negocio: antes, 403 y 409 (CAX-B-005).
 *  · E1, N1 · extender o avisar un pedido de otro negocio: antes, 409 `invalid_state_transition`.
 *  · E2, N2 · el dueño no cambia: extiende y avisa; fuera de tiempo recibe 409.
 *  · F1 · reclamar cobertura por fraude de un pedido de otro negocio: antes, 403. F2 · el dueño reclama igual que antes.
 *  · C1 · cancelar un pedido de otro cliente, en cualquier estado: antes, 409 `order_not_cancellable`.
 *  · C2 · el dueño no cambia: cancela a tiempo, y tarde recibe 409 `order_not_cancellable`.
 *  · Un pedido ajeno no se escribe.
 */
import { createClient } from '@supabase/supabase-js'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
const LOCAL_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'
process.env.NEXT_PUBLIC_SUPABASE_URL ??= LOCAL_URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= LOCAL_ANON_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY ??= LOCAL_SERVICE_ROLE_KEY

vi.mock('@/lib/inngest/client', () => ({
  sendOrderCreated: vi.fn(async () => ({})),
  sendOrderPaymentTimeout: vi.fn(async () => ({})),
}))

import { POST as claimFraud } from '../../app/api/v1/business/fraud-claims/route'
import { POST as extendPrep } from '../../app/api/v1/business/orders/[id]/extend-prep/route'
import { POST as notifyPickup } from '../../app/api/v1/business/orders/[id]/notify-pickup/route'
import { POST as requestValidation } from '../../app/api/v1/business/orders/[id]/request-validation/route'
import { PATCH as editOrder } from '../../app/api/v1/business/orders/[id]/route'
import { POST as validate } from '../../app/api/v1/business/orders/[id]/validate/route'
import { POST as cancel } from '../../app/api/v1/customer/orders/[id]/cancel/route'
import { E2E as FIXTURES } from '../../scripts/e2e-fixtures'
import {
  cleanup,
  localClient as db,
  E2E,
  type SeededOrder,
  seedPrepaidOrder,
  setOrderStatus,
} from './helpers/local-db'

const tokens = { negocio: '', cliente: '' }
const sembrados: SeededOrder[] = []

async function entrar(email: string): Promise<string> {
  const anon = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await anon.auth.signInWithPassword({ email, password: FIXTURES.PASSWORD })
  if (error || !data.session) throw new Error(`No se pudo entrar como ${email}: ${error?.message}`)
  return data.session.access_token
}

beforeAll(async () => {
  tokens.negocio = await entrar('negocio@e2e.local')
  tokens.cliente = await entrar('cliente@e2e.local')
})

afterEach(async () => {
  while (sembrados.length) {
    const s = sembrados.pop()
    if (!s) continue
    await db.from('order_event_log').delete().eq('order_id', s.orderId)
    await db.from('fraud_coverage_claims').delete().eq('order_id', s.orderId)
    await cleanup(s)
  }
})

/** Contraentrega en `status`: de otro negocio y sin cliente, o del negocio y el cliente e2e. */
async function pedido(status: string, propio = false) {
  const seed = await seedPrepaidOrder({ paymentIntent: 'pending_cash' })
  sembrados.push(seed)
  if (propio) {
    const { error } = await db
      .from('orders')
      .update({ business_id: E2E.BUSINESS_ID, customer_user_id: FIXTURES.CUSTOMER_USER_ID })
      .eq('id', seed.orderId)
    if (error) throw new Error(`no se pudo ligar el pedido: ${error.message}`)
  }
  await setOrderStatus(seed.orderId, status)
  return seed.orderId
}

/** Llama a la ruta y quita del cuerpo lo que cambia en cada petición. */
async function llamar(ruta: typeof validate, token: string, id: string) {
  const res = await ruta(
    new Request(`${LOCAL_URL}/api/v1/x`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({
        pass: true,
        prepTimeMinutes: 20,
        expectedUpdatedAt: '2026-12-23T00:00:00Z',
        totalAmount: 30,
        paymentIntent: 'pending_cash',
        // La reclamación lleva el pedido en el cuerpo.
        orderId: id,
        amount: 30,
        reason: 'No pagó',
      }),
    }),
    { params: Promise.resolve({ id }) },
  )
  const { requestId: _r, ...body } = (await res.json()) as Record<string, unknown>
  return { status: res.status, body }
}

const validar = (id: string) => llamar(validate, tokens.negocio, id)
const pedirValidacion = (id: string) => llamar(requestValidation, tokens.negocio, id)
const corregir = (id: string) => llamar(editOrder, tokens.negocio, id)
const extender = (id: string) => llamar(extendPrep, tokens.negocio, id)
const avisar = (id: string) => llamar(notifyPickup, tokens.negocio, id)
const reclamar = (id: string) => llamar(claimFraud, tokens.negocio, id)
const cancelar = (id: string) => llamar(cancel, tokens.cliente, id)

async function huella(id: string) {
  const { data } = await db.from('orders').select('status,updated_at').eq('id', id).single()
  return data
}

const ESTADOS = ['validando', 'pending_acceptance', 'awaiting_payment', 'preparing', 'cancelled']

describe('un pedido ajeno responde igual que uno inexistente', () => {
  it.each([
    ['V1. validar', validar],
    ['P1. pedir validación', pedirValidacion],
    ['M1. corregir', corregir],
    ['E1. extender', extender],
    ['N1. avisar', avisar],
    ['F1. reclamar cobertura', reclamar],
    ['C1. cancelar', cancelar],
  ])('%s, en cualquier estado', async (_nombre, accion) => {
    const inexistente = await accion(crypto.randomUUID())
    expect(inexistente.status).toBe(404)
    expect(inexistente.body).toMatchObject({ code: 'not_found' })
    for (const estado of ESTADOS) {
      const ajeno = await pedido(estado)
      const antes = await huella(ajeno)
      expect(await accion(ajeno), estado).toEqual(inexistente)
      expect(await huella(ajeno), estado).toEqual(antes)
    }
  })
})

describe('el dueño ve lo mismo que antes', () => {
  it('V2. el negocio valida su pedido y, si ya avanzó, recibe su estado', async () => {
    const id = await pedido('validando', true)
    expect(await validar(id)).toMatchObject({
      status: 200,
      body: { data: { ok: true, status: 'preparing' } },
    })
    expect(await validar(id)).toMatchObject({
      status: 200,
      body: { data: { ok: false, status: 'preparing' } },
    })
  })

  it('P2. el negocio pide validar su pedido y repetirlo no cambia nada', async () => {
    const id = await pedido('pending_acceptance', true)
    const primera = await pedirValidacion(id)
    expect(primera).toMatchObject({ status: 200, body: { data: { requires_validation: true } } })
    expect(await pedirValidacion(id)).toEqual(primera)
  })

  it('M2. corregir con una versión vieja sigue siendo 409 con el pedido fresco', async () => {
    const id = await pedido('preparing', true)
    await db.from('orders').update({ source: 'business_manual' }).eq('id', id)
    expect(await corregir(id)).toMatchObject({
      status: 409,
      body: { code: 'conflict', current: { id } },
    })
  })

  it('E2. el negocio extiende su pedido en cocina; fuera de cocina recibe 409', async () => {
    const id = await pedido('preparing', true)
    expect(await extender(id)).toMatchObject({ status: 200, body: { data: { extended: true } } })
    await setOrderStatus(id, 'waiting_driver')
    expect(await extender(id)).toMatchObject({
      status: 409,
      body: { code: 'invalid_state_transition' },
    })
  })

  it('N2. avisar un pedido propio que no es de recojo sigue siendo 409', async () => {
    expect(await avisar(await pedido('preparing', true))).toMatchObject({
      status: 409,
      body: {
        code: 'invalid_state_transition',
        detail: 'Esta accion es solo para pedidos de recojo',
      },
    })
  })

  it('F2. el negocio reclama cobertura de su pedido', async () => {
    const id = await pedido('delivered', true)
    expect(await reclamar(id)).toMatchObject({
      status: 200,
      body: { data: { order_id: id, status: 'pending' } },
    })
  })

  it('C2. el cliente cancela a tiempo; tarde recibe 409 order_not_cancellable', async () => {
    const aTiempo = await pedido('pending_acceptance', true)
    expect(await cancelar(aTiempo)).toMatchObject({
      status: 200,
      body: { data: { status: 'cancelled' } },
    })
    const tarde = await pedido('preparing', true)
    expect(await cancelar(tarde)).toMatchObject({
      status: 409,
      body: { code: 'order_not_cancellable' },
    })
  })
})
