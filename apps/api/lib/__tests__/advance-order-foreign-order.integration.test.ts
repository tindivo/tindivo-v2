/**
 * Un pedido ajeno y uno inexistente responden igual en `advance_order` (CAX-003, Codex lote A R1).
 *
 * QUÉ AMARRA
 *  · Un negocio que manda el UUID de un pedido de otro negocio recibe exactamente la misma negativa
 *    (`code`, `message`, `details`, `hint`) que con un UUID que no existe: P0002 con «Este pedido no
 *    existe o ya no está a tu cargo». Antes, P0001 «No autorizado sobre este pedido» frente a P0002
 *    «Pedido no existe» revelaba que el pedido existía.
 *  · Lo mismo para el motorizado: `deliver` de un pedido que no tiene asignado y `take` en un negocio
 *    donde no está autorizado (`driver_restaurants`). Y un usuario sin fila de motorizado: «Motorizado
 *    no encontrado» sale antes de leer el pedido, así que tampoco dice si el pedido existe.
 *  · Ninguna de esas llamadas escribe: el pedido no cambia (`updated_at`) y no hay eventos nuevos.
 *  · Por HTTP, las dos rutas de transición dan 404 con el mismo cuerpo, salvo `requestId` e `instance`.
 *  · `advance_order` sigue siendo una sola función (supabase/AGENTS.md: reemplaza, no duplica).
 */
import { execFileSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handleOrderTransition } from '../http/order-transition'
import {
  cleanupLedgerWorld,
  type LedgerWorld,
  seedLedgerWorld,
  seedOrder,
} from './helpers/ledger-fixtures'
import { localClient as db, E2E, setOrderStatus } from './helpers/local-db'

const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
const LOCAL_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'
const DB_CONTAINER = 'supabase_db_zpnipajgwfthxhdtzhly'
const TEXTO = 'Este pedido no existe o ya no está a tu cargo'

process.env.NEXT_PUBLIC_SUPABASE_URL ??= LOCAL_URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= LOCAL_ANON_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY ??= LOCAL_SERVICE_ROLE_KEY

type ErrorRpc = { code?: string; message?: string; details?: string | null; hint?: string | null }

let world: LedgerWorld
const tokens = { negocio: '', motorizado: '' }

async function iniciarSesion(email: string) {
  const anon = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await anon.auth.signInWithPassword({
    email,
    password: 'e2e-password-12345',
  })
  if (error || !data.session) {
    throw new Error(
      `No se pudo autenticar ${email}: ${error?.message}. Corre \`pnpm db:seed:e2e\`.`,
    )
  }
  return data.session.access_token
}

beforeAll(async () => {
  world = await seedLedgerWorld()
  tokens.negocio = await iniciarSesion('negocio@e2e.local')
  tokens.motorizado = await iniciarSesion('motorizado@e2e.local')
})

afterAll(async () => {
  if (world) await cleanupLedgerWorld(world)
})

const avanzar = (
  id: string,
  actor: string,
  rol: 'business' | 'driver',
  accion: string,
  params: Record<string, unknown> = {},
) =>
  db.rpc('advance_order', {
    p_order_id: id,
    p_actor_user_id: actor,
    p_actor_role: rol,
    p_action: accion,
    p_params: params,
  })

/** Lo observable de una negativa de la RPC. */
function negativa(error: ErrorRpc | null) {
  return {
    code: error?.code,
    message: error?.message,
    details: error?.details ?? null,
    hint: error?.hint ?? null,
  }
}

/** Fotografía de lo que una llamada rechazada no debe tocar. */
async function huella(id: string) {
  const { data: o } = await db
    .from('orders')
    .select('status,updated_at,driver_id')
    .eq('id', id)
    .single()
  const { count: eventos } = await db
    .from('domain_events')
    .select('id', { count: 'exact', head: true })
    .eq('aggregate_id', id)
  const { count: bitacora } = await db
    .from('order_event_log')
    .select('id', { count: 'exact', head: true })
    .eq('order_id', id)
  return { o, eventos, bitacora }
}

/** Pedido de `world` ya recogido por su propio motorizado. */
async function pedidoRecogido() {
  const id = await seedOrder(world)
  await db.from('orders').update({ driver_id: world.driverId }).eq('id', id)
  await setOrderStatus(id, 'picked_up')
  return id
}

describe('por RPC: ajeno e inexistente son indistinguibles', () => {
  it('A. negocio: el pedido de otro negocio y un UUID al azar dan la misma negativa, sin escribir', async () => {
    const ajeno = await seedOrder(world)
    await setOrderStatus(ajeno, 'pending_acceptance')
    const antes = await huella(ajeno)

    const r1 = await avanzar(ajeno, E2E.BUSINESS_USER_ID, 'business', 'accept', {
      prepTimeMinutes: 20,
    })
    const r2 = await avanzar(crypto.randomUUID(), E2E.BUSINESS_USER_ID, 'business', 'accept', {
      prepTimeMinutes: 20,
    })

    expect(negativa(r1.error)).toEqual(negativa(r2.error))
    expect(negativa(r1.error)).toEqual({ code: 'P0002', message: TEXTO, details: null, hint: null })
    expect(await huella(ajeno)).toEqual(antes)
  })

  it('A2. negocio: cancelar un pedido ajeno tampoco se distingue ni escribe', async () => {
    const ajeno = await seedOrder(world)
    const antes = await huella(ajeno)

    const r1 = await avanzar(ajeno, E2E.BUSINESS_USER_ID, 'business', 'cancel', {
      reason: 'business_cancelled',
      cancelReasonDetail: 'other',
    })
    const r2 = await avanzar(crypto.randomUUID(), E2E.BUSINESS_USER_ID, 'business', 'cancel', {
      reason: 'business_cancelled',
      cancelReasonDetail: 'other',
    })

    expect(negativa(r1.error)).toEqual(negativa(r2.error))
    expect(r1.error?.code).toBe('P0002')
    expect(await huella(ajeno)).toEqual(antes)
  })

  it('B. motorizado: deliver de un pedido que no tiene asignado es igual a uno inexistente', async () => {
    const ajeno = await pedidoRecogido()
    const antes = await huella(ajeno)

    const r1 = await avanzar(ajeno, E2E.DRIVER_USER_ID, 'driver', 'deliver', {
      paymentReal: 'paid_cash',
    })
    const r2 = await avanzar(crypto.randomUUID(), E2E.DRIVER_USER_ID, 'driver', 'deliver', {
      paymentReal: 'paid_cash',
    })

    expect(negativa(r1.error)).toEqual(negativa(r2.error))
    expect(negativa(r1.error)).toEqual({ code: 'P0002', message: TEXTO, details: null, hint: null })
    expect(await huella(ajeno)).toEqual(antes)
  })

  it('C. motorizado: take en un negocio donde no está autorizado es igual a uno inexistente', async () => {
    const ajeno = await seedOrder(world)
    const { error: unlinkErr } = await db
      .from('driver_restaurants')
      .delete()
      .eq('driver_id', world.driverId)
      .eq('business_id', world.businessId)
    if (unlinkErr) throw new Error(`no se pudo desvincular: ${unlinkErr.message}`)
    const { count: sigue } = await db
      .from('driver_restaurants')
      .select('*', { count: 'exact', head: true })
      .eq('driver_id', world.driverId)
      .eq('business_id', world.businessId)
    expect(sigue).toBe(0)
    const antes = await huella(ajeno)

    try {
      const r1 = await avanzar(ajeno, world.driverUserId, 'driver', 'take')
      const r2 = await avanzar(crypto.randomUUID(), world.driverUserId, 'driver', 'take')

      expect(negativa(r1.error)).toEqual(negativa(r2.error))
      expect(negativa(r1.error)).toEqual({
        code: 'P0002',
        message: TEXTO,
        details: null,
        hint: null,
      })
      expect(await huella(ajeno)).toEqual(antes)
    } finally {
      await db
        .from('driver_restaurants')
        .upsert(
          { driver_id: world.driverId, business_id: world.businessId },
          { ignoreDuplicates: true },
        )
    }
  })

  it('C2. un usuario sin fila de motorizado recibe lo mismo con un pedido real que con uno inexistente', async () => {
    const real = await pedidoRecogido()
    const antes = await huella(real)

    // El dueño del negocio no es motorizado: no tiene fila en `drivers`.
    const r1 = await avanzar(real, E2E.BUSINESS_USER_ID, 'driver', 'deliver', {
      paymentReal: 'paid_cash',
    })
    const r2 = await avanzar(crypto.randomUUID(), E2E.BUSINESS_USER_ID, 'driver', 'deliver', {
      paymentReal: 'paid_cash',
    })

    expect(r1.error).not.toBeNull()
    expect(negativa(r1.error)).toEqual(negativa(r2.error))
    expect(await huella(real)).toEqual(antes)
  })

  it('D. sin regresión: el dueño y el motorizado asignado siguen pudiendo avanzar', async () => {
    const propio = await seedOrder(world)
    await setOrderStatus(propio, 'pending_acceptance')
    const ok = await avanzar(propio, world.businessUserId, 'business', 'accept', {
      prepTimeMinutes: 20,
    })
    expect(ok.error).toBeNull()

    const recogido = await pedidoRecogido()
    const entrega = await avanzar(recogido, world.driverUserId, 'driver', 'deliver', {
      paymentReal: 'paid_cash',
    })
    expect(entrega.error).toBeNull()
  })
})

describe('por HTTP: 404 igual para ajeno e inexistente', () => {
  const peticion = (rol: 'business' | 'driver', token: string, body: Record<string, unknown>) =>
    new Request(`${LOCAL_URL}/api/v1/${rol}/orders/x/transition`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })

  /** El cuerpo sin lo que cambia en cada petición. */
  async function cuerpo(res: Response) {
    const json = (await res.json()) as Record<string, unknown>
    const { requestId: _r, instance: _i, ...resto } = json
    return resto
  }

  it('E. POST /business/orders/{id}/transition: ajeno y UUID al azar dan 404 con el mismo cuerpo', async () => {
    const ajeno = await seedOrder(world)
    await setOrderStatus(ajeno, 'pending_acceptance')
    const antes = await huella(ajeno)
    const body = { action: 'accept', prepTimeMinutes: 20 }

    const r1 = await handleOrderTransition(
      peticion('business', tokens.negocio, body),
      'business',
      ajeno,
    )
    const r2 = await handleOrderTransition(
      peticion('business', tokens.negocio, body),
      'business',
      crypto.randomUUID(),
    )

    expect(r1.status).toBe(404)
    expect(r2.status).toBe(404)
    const [c1, c2] = [await cuerpo(r1), await cuerpo(r2)]
    expect(c1).toEqual(c2)
    expect(JSON.stringify(c1)).toContain('not_found')
    expect(await huella(ajeno)).toEqual(antes)
  })

  it('F. POST /driver/orders/{id}/transition: ajeno y UUID al azar dan 404 con el mismo cuerpo', async () => {
    const ajeno = await pedidoRecogido()
    const antes = await huella(ajeno)
    const body = { action: 'deliver', paymentReal: 'paid_cash' }

    const r1 = await handleOrderTransition(
      peticion('driver', tokens.motorizado, body),
      'driver',
      ajeno,
    )
    const r2 = await handleOrderTransition(
      peticion('driver', tokens.motorizado, body),
      'driver',
      crypto.randomUUID(),
    )

    expect(r1.status).toBe(404)
    expect(r2.status).toBe(404)
    const [c1, c2] = [await cuerpo(r1), await cuerpo(r2)]
    expect(c1).toEqual(c2)
    expect(await huella(ajeno)).toEqual(antes)
  })
})

describe('catálogo', () => {
  it('G. una sola advance_order, solo para service_role', () => {
    const out = execFileSync(
      'docker',
      [
        'exec',
        DB_CONTAINER,
        'psql',
        '-U',
        'postgres',
        '-tAc',
        "select count(*) || '|' || bool_or(has_function_privilege('anon', oid, 'EXECUTE')) || '|' || bool_or(has_function_privilege('authenticated', oid, 'EXECUTE')) || '|' || bool_and(has_function_privilege('service_role', oid, 'EXECUTE')) from pg_proc where proname = 'advance_order' and pronamespace = 'public'::regnamespace",
      ],
      { encoding: 'utf8' },
    ).trim()
    expect(out).toBe('1|false|false|true')
  })
})
