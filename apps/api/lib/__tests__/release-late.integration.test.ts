/**
 * Un «soltar» que el servidor aplica tarde no le quita el pedido a quien siguió con él (D-R2-3, Codex lote D).
 *
 * El teléfono da por fallido el «soltar» (se cortó la red), pero la petición sigue viva en el servidor. El motorizado
 * marca «Llegué», o suelta y vuelve a tomar, y el «soltar» viejo entra después. `advance_order` (0306) lo compara, con
 * la fila ya bloqueada, con lo que el motorizado veía al tocar (`expectedStatus` y `expectedHeadingAt`). Un traspaso de
 * ida y vuelta también es otro viaje: `apply_order_transfer` renueva `heading_at` (0313).
 *
 * El intercalado es real: otra sesión de Postgres registra la acción posterior y retiene la fila; el «soltar», por HTTP,
 * se queda esperando ese bloqueo y decide cuando la otra confirma.
 */
import { createClient } from '@supabase/supabase-js'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { handleOrderTransition } from '../http/order-transition'
import { cleanup, localClient as db, E2E, seedContraentregaOrder } from './helpers/local-db'
import { sesionRetenida } from './helpers/psql-session'

const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
const LOCAL_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'
process.env.NEXT_PUBLIC_SUPABASE_URL ??= LOCAL_URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= LOCAL_ANON_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY ??= LOCAL_SERVICE_ROLE_KEY

let token = ''
let seeded: Awaited<ReturnType<typeof seedContraentregaOrder>>

/** Una acción del motorizado e2e como SQL, para la sesión que retiene la fila. */
const accion = (action: string, params = '{}') =>
  `SELECT public.advance_order('${seeded.orderId}', '${E2E.DRIVER_USER_ID}', 'driver', '${action}', '${params}');`
const soltarSql = () => accion('release', '{"reason":"otro"}')

async function hacer(action: string) {
  const { error } = await db.rpc('advance_order', {
    p_order_id: seeded.orderId,
    p_actor_user_id: E2E.DRIVER_USER_ID,
    p_actor_role: 'driver',
    p_action: action,
  })
  expect(error).toBeNull()
}

async function pedido() {
  const { data } = await db
    .from('orders')
    .select('status,driver_id,heading_at')
    .eq('id', seeded.orderId)
    .single()
  if (!data) throw new Error('no está el pedido')
  return data
}

/** Cuántas veces se soltó, según el outbox y el historial. */
async function vecesSoltado() {
  const outbox = await db
    .from('domain_events')
    .select('id', { count: 'exact', head: true })
    .eq('aggregate_id', seeded.orderId)
    .eq('event_type', 'OrderReleased')
  const historial = await db
    .from('order_event_log')
    .select('id', { count: 'exact', head: true })
    .eq('order_id', seeded.orderId)
    .eq('event_type', 'order.release')
  return [outbox.count, historial.count]
}

function soltar(visto: Record<string, unknown> = {}) {
  const req = new Request(`${LOCAL_URL}/api/v1/driver/orders/x/transition`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: 'release', reason: 'otro', ...visto }),
  })
  return handleOrderTransition(req, 'driver', seeded.orderId)
}

/** Lo que el motorizado tiene en pantalla: estos dos campos salen tal cual en `GET /driver/orders/{id}`. */
async function loQueVe() {
  const o = await pedido()
  return { expectedStatus: o.status, expectedHeadingAt: o.heading_at }
}

beforeAll(async () => {
  const anon = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await anon.auth.signInWithPassword({
    email: 'motorizado@e2e.local',
    password: 'e2e-password-12345',
  })
  if (error || !data.session) throw new Error(`Sin motorizado e2e: ${error?.message}`)
  token = data.session.access_token
})
beforeEach(async () => {
  seeded = await seedContraentregaOrder(E2E.BUSINESS_ID)
  await hacer('take')
})
afterEach(async () => {
  await cleanup(seeded)
})

describe('el «soltar» entra después de lo que se hizo después', () => {
  it.each([
    ['«Llegué»', () => accion('arrived'), 'waiting_at_restaurant', 0],
    ['soltarlo y volver a tomarlo', () => soltarSql() + accion('take'), 'heading_to_restaurant', 1],
    [
      'soltarlo, volver a tomarlo y «Llegué»',
      () => soltarSql() + accion('take') + accion('arrived'),
      'waiting_at_restaurant',
      1,
    ],
  ] as const)('%s: el viejo se rechaza, sin cambiar nada ni emitir eventos', async (_caso, sql, estado, sueltas) => {
    const visto = await loQueVe()
    const { terminado } = await sesionRetenida(`soltar-${seeded.orderId}`, sql())
    const inicio = Date.now()
    const res = await soltar(visto)
    // Esperó de verdad al bloqueo de la otra sesión.
    expect(Date.now() - inicio).toBeGreaterThan(500)
    await terminado

    expect(await pedido()).toMatchObject({ status: estado, driver_id: E2E.DRIVER_ID })
    expect(await vecesSoltado()).toEqual([sueltas, sueltas])
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      code: 'invalid_state_transition',
      detail: 'Este pedido cambió y sigue a tu cargo. Suéltalo otra vez si aún quieres.',
    })
  })

  it('en el local, suelta, lo vuelve a tomar y llega otra vez: mismo estado, otra asignación, y también se rechaza', async () => {
    await hacer('arrived')
    const visto = await loQueVe()
    const { terminado } = await sesionRetenida(
      `soltar-${seeded.orderId}`,
      soltarSql() + accion('take') + accion('arrived'),
    )
    const res = await soltar(visto)
    await terminado
    expect(await pedido()).toMatchObject({
      status: 'waiting_at_restaurant',
      driver_id: E2E.DRIVER_ID,
    })
    expect(res.status).toBe(409)
  })
})

/** El pedido pasa de un motorizado al otro: lo pide el que lo recibe y el que lo lleva lo cede, hablando o callando. */
async function traspasa(de: string, a: string, como: 'accepted' | 'expired') {
  const { data, error } = await db.rpc('request_order_transfer', {
    p_to_driver_user_id: a,
    p_order_id: seeded.orderId,
    p_reason: 'ida y vuelta',
  })
  expect(error).toBeNull()
  const id = (data as { id: string }).id
  if (como === 'accepted') {
    const res = await db.rpc('respond_order_transfer', {
      p_request_id: id,
      p_responder_user_id: de,
      p_accept: true,
    })
    expect(res.error).toBeNull()
    return
  }
  const { data: req } = await db.from('order_transfer_requests').select('*').eq('id', id).single()
  const res = await db.rpc('apply_order_transfer', { p_req: req, p_final: 'expired' })
  expect(res).toMatchObject({ error: null, data: true })
}

describe('traspaso de ida y vuelta (A→B→A): el «soltar» del primer viaje no vale en el segundo', () => {
  it.each([
    ['camino del local', 'accepted'],
    ['camino del local', 'expired'],
    ['en el local', 'accepted'],
    ['en el local', 'expired'],
  ] as const)('%s, cedido así: %s', async (donde, como) => {
    if (donde === 'en el local') await hacer('arrived')
    const visto = await loQueVe()
    await traspasa(E2E.DRIVER_USER_ID, E2E.DRIVER_2_USER_ID, como)
    await traspasa(E2E.DRIVER_2_USER_ID, E2E.DRIVER_USER_ID, como)

    const res = await soltar(visto)
    expect(res.status).toBe(409)
    expect(await pedido()).toMatchObject({
      status: visto.expectedStatus,
      driver_id: E2E.DRIVER_ID,
    })
    expect(await vecesSoltado()).toEqual([0, 0])
    // Con lo que ve ahora, sí.
    expect((await soltar(await loQueVe())).status).toBe(200)
  })
})

describe('lo que se sigue pudiendo soltar', () => {
  it('la app de antes, que no dice lo que veía: igual que siempre', async () => {
    await hacer('arrived')
    expect((await soltar()).status).toBe(200)
    expect((await pedido()).driver_id).toBeNull()
  })

  it.each([
    'camino del local',
    'en el local',
  ])('nada cambió desde que lo vio, %s', async (donde) => {
    if (donde === 'en el local') await hacer('arrived')
    expect((await soltar(await loQueVe())).status).toBe(200)
    expect((await pedido()).driver_id).toBeNull()
  })

  it('la cocina lo marcó listo entre medias: no es asunto suyo, se suelta', async () => {
    const visto = await loQueVe()
    const { error } = await db
      .from('orders')
      .update({ ready_early_used: true, ready_early_at: new Date().toISOString() })
      .eq('id', seeded.orderId)
    expect(error).toBeNull()
    expect((await soltar(visto)).status).toBe(200)
  })

  it('su «Llegué» aún no salió del teléfono y suelta: vale lo último que tocó', async () => {
    const visto = { ...(await loQueVe()), expectedStatus: 'waiting_at_restaurant' }
    expect((await soltar(visto)).status).toBe(200)
  })
})
