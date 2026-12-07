/**
 * `withIdempotency` (legado: reclamos de fraude, incidentes, traspasos) CONTRA LA BASE LOCAL REAL.
 * El mock de `idempotency.test.ts` concede siempre la reserva; aquí la concede o la niega la
 * tabla `idempotency_keys` (PK `(key, scope)`), así que se prueba la carrera y el aislamiento.
 *
 * Y la firma, los permisos y el `SECURITY DEFINER` de `advance_courier_order` (0301).
 */
import { execFile } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import { DomainError } from '@tindivo/core'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { withIdempotency } from '../http/idempotency'
import { rpcError } from '../http/rpc-error'
import { localClient as db } from './helpers/local-db'
import {
  callCreateCourierOrder,
  cleanupCourier,
  seedCourierCustomer,
  setCourierEnabled,
  setCourierIgnoreSchedule,
  setCourierMaxActivePerPhone,
} from './helpers/local-db-courier'

const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
const DB_CONTAINER = 'supabase_db_zpnipajgwfthxhdtzhly'

const claves: string[] = []
const clientes: string[] = []
let courierAntes: Record<string, unknown> | null = null

const nuevaClave = () => {
  const k = crypto.randomUUID()
  claves.push(k)
  return k
}

beforeAll(async () => {
  const { data } = await db.from('app_settings').select('value').eq('key', 'courier').single()
  courierAntes = (data?.value as Record<string, unknown>) ?? null
  await setCourierEnabled(true)
  await setCourierIgnoreSchedule(true)
  await setCourierMaxActivePerPhone(5)
})

afterEach(async () => {
  if (claves.length > 0) await db.from('idempotency_keys').delete().in('key', claves)
  claves.length = 0
  if (clientes.length > 0) await cleanupCourier({ customerUserIds: clientes })
  clientes.length = 0
})

afterAll(async () => {
  if (courierAntes) {
    await db.from('app_settings').update({ value: courierAntes }).eq('key', 'courier')
  }
})

async function fila(key: string, scope: string) {
  const { data, error } = await db
    .from('idempotency_keys')
    .select('user_id, status, response_status')
    .eq('key', key)
    .eq('scope', scope)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

const A = crypto.randomUUID()
const B = crypto.randomUUID()
const args = (key: string, scope: string, userId = A) => ({ key, scope, userId, requestHash: 'h' })

describe('withIdempotency contra la base real', () => {
  it('1 · dos llamadas con la misma clave a la vez: el handler corre UNA vez y la otra recibe 409', async () => {
    const key = nuevaClave()
    let corridas = 0
    // Candado determinista: el handler de la primera no termina hasta que la segunda ya fue
    // rechazada, sin depender de cuánto tarde la máquina.
    let arrancó: () => void = () => {}
    const handlerArrancó = new Promise<void>((r) => {
      arrancó = r
    })
    let soltar: () => void = () => {}
    const segundaRechazada = new Promise<void>((r) => {
      soltar = r
    })
    const handler = async () => {
      corridas++
      arrancó()
      await segundaRechazada
      return { status: 201, body: { ok: true } }
    }
    const primera = withIdempotency(db, args(key, 'idem_it_a'), handler)
    await handlerArrancó // la primera ya reclamó la clave y está dentro del handler
    const segunda = await withIdempotency(db, args(key, 'idem_it_a'), handler).then(
      (value) => ({ value }),
      (reason: unknown) => ({ reason }),
    )
    soltar()
    expect(await primera).toEqual({ status: 201, body: { ok: true }, replayed: false })

    expect(corridas).toBe(1)
    expect('reason' in segunda).toBe(true)
    const reason = (segunda as { reason: unknown }).reason
    expect(reason).toBeInstanceOf(DomainError)
    expect((reason as DomainError).code).toBe('conflict')
    expect((await fila(key, 'idem_it_a'))?.status).toBe('completed')

    // Un tercer intento, ya completado, reproduce la respuesta sin correr el handler.
    const replay = await withIdempotency(db, args(key, 'idem_it_a'), handler)
    expect(replay).toEqual({ status: 201, body: { ok: true }, replayed: true })
    expect(corridas).toBe(1)
  })

  it('2 · liberar la reserva de A no borra otro alcance ni la clave de otro usuario', async () => {
    const key = nuevaClave()
    const otraClave = nuevaClave()
    const claveDeB = nuevaClave()
    // Reservas ajenas que NO deben tocarse: la misma clave en otro alcance y dos claves de B.
    const { error } = await db.from('idempotency_keys').insert([
      { key, scope: 'idem_it_otro', user_id: A, request_hash: 'h', status: 'reserved' },
      { key: otraClave, scope: 'idem_it_b', user_id: B, request_hash: 'h', status: 'reserved' },
      { key: claveDeB, scope: 'idem_it_b', user_id: B, request_hash: 'h', status: 'reserved' },
    ])
    expect(error).toBeNull()

    // A reclama su (key, idem_it_b) y la rechaza el servidor: solo se borra esa fila.
    await expect(
      withIdempotency(db, args(key, 'idem_it_b'), async () => {
        throw new DomainError('no', 'validation_error')
      }),
    ).rejects.toBeInstanceOf(DomainError)
    expect(await fila(key, 'idem_it_b')).toBeNull()
    expect((await fila(key, 'idem_it_otro'))?.status).toBe('reserved')

    // A usa la clave de B (mismo key y scope): no la reclama, no corre el handler y no la borra.
    let corrio = false
    await expect(
      withIdempotency(db, args(claveDeB, 'idem_it_b', A), async () => {
        corrio = true
        throw new DomainError('no', 'validation_error')
      }),
    ).rejects.toMatchObject({ code: 'idempotency_conflict' })
    expect(corrio).toBe(false)
    expect((await fila(claveDeB, 'idem_it_b'))?.user_id).toBe(B)
    expect((await fila(otraClave, 'idem_it_b'))?.user_id).toBe(B)
  })

  it('3 · un rechazo determinista (P0001 real) libera la clave y el reintento completa', async () => {
    const key = nuevaClave()
    let corridas = 0
    const rechazo = async () => {
      corridas++
      // `advance_courier_order` sin motivo de cancelación: P0001 `courier_cancel_reason_required`.
      const { error } = await db.rpc('advance_courier_order', {
        p_courier_order_id: crypto.randomUUID(),
        p_actor_user_id: crypto.randomUUID(),
        p_action: 'cancel',
      })
      if (error) rpcError(error)
      return { status: 200, body: {} }
    }
    await expect(withIdempotency(db, args(key, 'idem_it_c'), rechazo)).rejects.toMatchObject({
      code: 'validation_error',
      message: expect.stringContaining('courier_cancel_reason_required'),
    })
    expect(await fila(key, 'idem_it_c')).toBeNull()

    const r = await withIdempotency(db, args(key, 'idem_it_c'), async () => {
      corridas++
      return { status: 201, body: { vez: 2 } }
    })
    expect(r).toEqual({ status: 201, body: { vez: 2 }, replayed: false })
    expect(corridas).toBe(2)
    expect((await fila(key, 'idem_it_c'))?.status).toBe('completed')
  })

  it('4 · escritura confirmada y respuesta perdida: la reserva se conserva y no se duplica', async () => {
    const c = await seedCourierCustomer()
    clientes.push(c.userId)
    const key = nuevaClave()
    let corridas = 0
    const confirmaYSeCae = async () => {
      corridas++
      const { error } = await callCreateCourierOrder({
        customerUserId: c.userId,
        requesterPhone: c.phone,
      })
      if (error) throw new Error(error.message)
      throw new Error('socket hang up') // la RPC se confirmó; la respuesta no llegó
    }
    await expect(
      withIdempotency(db, args(key, 'idem_it_d', c.userId), confirmaYSeCae),
    ).rejects.toThrow('socket hang up')
    expect((await fila(key, 'idem_it_d'))?.status).toBe('reserved')

    // El reintento con la misma clave NO vuelve a escribir: 409.
    await expect(
      withIdempotency(db, args(key, 'idem_it_d', c.userId), confirmaYSeCae),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(corridas).toBe(1)

    const { count } = await db
      .from('courier_orders')
      .select('id', { count: 'exact', head: true })
      .eq('customer_user_id', c.userId)
    expect(count).toBe(1)
  })
})

// ── advance_courier_order: firma, definer y permisos (0301) ───────────────────

function psql(sql: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'docker',
      ['exec', DB_CONTAINER, 'psql', '-U', 'postgres', '-At', '-F', '|', '-c', sql],
      { timeout: 60_000 },
      (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out.trim())),
    )
  })
}

describe('advance_courier_order: firma, SECURITY DEFINER y permisos', () => {
  it('tiene UNA sola firma, es SECURITY DEFINER y fija search_path vacío', async () => {
    const out = await psql(
      `select p.prosecdef, coalesce(array_to_string(p.proconfig, ','), '') ` +
        `from pg_proc p join pg_namespace n on n.oid = p.pronamespace ` +
        `where n.nspname = 'public' and p.proname = 'advance_courier_order'`,
    )
    const filas = out.split('\n').filter(Boolean)
    expect(filas).toHaveLength(1)
    const [definer, config] = (filas[0] as string).split('|')
    expect(definer).toBe('t')
    expect(config).toMatch(/search_path=""/)
  })

  const llamada = {
    p_courier_order_id: '00000000-0000-4000-8000-000000000000',
    p_actor_user_id: '00000000-0000-4000-8000-000000000001',
    p_action: 'report_problem',
  }

  it('anon no puede ejecutarla (42501)', async () => {
    const anon = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { error } = await anon.rpc('advance_courier_order', llamada)
    expect(error?.code).toBe('42501')
  })

  it('authenticated no puede ejecutarla (42501)', async () => {
    const seed = await seedCourierCustomer()
    clientes.push(seed.userId)
    const email = (await db.auth.admin.getUserById(seed.userId)).data.user?.email as string
    const cliente = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { error: login } = await cliente.auth.signInWithPassword({
      email,
      password: 'test-password-12345',
    })
    expect(login).toBeNull()
    const { error } = await cliente.rpc('advance_courier_order', llamada)
    expect(error?.code).toBe('42501')
  })

  it('service_role sí puede: llega a la función (courier_not_found, no permission denied)', async () => {
    const { error } = await db.rpc('advance_courier_order', llamada)
    expect(error?.code).toBe('P0002')
    expect(error?.message).toContain('courier_not_found')
  })
})
