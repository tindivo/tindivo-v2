/**
 * Los roles de cliente no escriben directo las tablas del servidor (CAX-001, Codex lote A R1; 0307).
 *
 * QUÉ AMARRA
 *  · Catálogo: `anon` no tiene INSERT, UPDATE, DELETE ni TRUNCATE en ninguna relación de `public`;
 *    `authenticated` los tiene exactamente en las 10 tablas del mapa de abajo y en ninguna otra, ni
 *    por columna (una tabla nueva, un `GRANT ALL` o un `GRANT UPDATE (col)` futuros rompen esta
 *    prueba); los privilegios por defecto de `postgres`, en `public` y globales, no les dan escritura.
 *  · Con el JWT real de un admin, la cuenta de cobro de otro negocio (`business_payment_qrs`) no se
 *    reescribe: `bpq_admin_all` sigue, pero sin el privilegio de tabla no alcanza.
 *  · Con el JWT real de un admin, por PostgREST: cancelar como `no_show` un pago único confirmado,
 *    reabrir un cancelado, sacar un pedido de `delivered`, insertar en `business_charges` y tocar
 *    `businesses.balance_due` se niegan con 42501 («permission denied»), sin cambiar la fila y sin
 *    cargos, eventos ni bitácora nuevos. Antes, `ord_admin_all` más los privilegios por defecto lo
 *    dejaban pasar sin ninguna guarda de `advance_order`.
 *  · Sin regresión con JWT reales: el admin lee `orders` y actualiza `address_directory`; el dueño
 *    hace upsert en `business_schedule` y crea y borra un `menu_items`; el cliente inserta, actualiza
 *    y borra `customer_addresses`, `customer_address_save` funciona y puede descartar una reseña
 *    (`order_review_dismissals`).
 */
import { execFileSync } from 'node:child_process'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  cleanup,
  localClient as db,
  E2E,
  type SeededOrder,
  seedPrepaidOrder,
  setOrderStatus,
} from './helpers/local-db'
import { DB_CONTAINER } from './helpers/psql-session'

const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
const CUSTOMER = 'e2e00000-0000-4000-8000-000000000003'
const E2E_CATEGORY = 'e2e00000-0000-4000-8000-000000000030'

/**
 * Lo único que `authenticated` puede escribir directo: tablas con política de escritura de dueño que las
 * webs escriben con su JWT. `business_payment_qrs`, `driver_availability` y `push_subscriptions` no están:
 * las webs solo las leen y las escribe `apps/api` con `service_role`.
 */
const ESCRITURA_AUTHENTICATED: Record<string, string> = {
  address_directory: 'DELETE,INSERT,UPDATE',
  business_schedule: 'DELETE,INSERT,UPDATE',
  business_service_days: 'DELETE,INSERT,UPDATE',
  customer_addresses: 'DELETE,INSERT,UPDATE',
  menu_categories: 'DELETE,INSERT,UPDATE',
  menu_item_modifier_groups: 'DELETE,INSERT,UPDATE',
  menu_items: 'DELETE,INSERT,UPDATE',
  menu_modifier_groups: 'DELETE,INSERT,UPDATE',
  menu_modifier_options: 'DELETE,INSERT,UPDATE',
  order_review_dismissals: 'INSERT',
}

function psql(sql: string) {
  return execFileSync('docker', ['exec', DB_CONTAINER, 'psql', '-U', 'postgres', '-tAc', sql], {
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .filter(Boolean)
}

/** Privilegios de escritura de `rol` por relación de `public`, solo las que tienen alguno. */
function escrituraDe(rol: 'anon' | 'authenticated') {
  const filas = psql(`
    select c.relname || '|' || string_agg(p.priv, ',' order by p.priv)
      from pg_class c
      cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) as p(priv)
     where c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p', 'v', 'm', 'f')
       -- INSERT y UPDATE también se conceden por columna: has_any_column_privilege ve los dos niveles.
       and case when p.priv in ('INSERT', 'UPDATE')
                then has_any_column_privilege('${rol}', c.oid, p.priv)
                else has_table_privilege('${rol}', c.oid, p.priv) end
     group by c.relname
     order by c.relname`)
  return Object.fromEntries(filas.map((f) => f.split('|') as [string, string]))
}

async function sesionDe(email: string): Promise<SupabaseClient> {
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
  return createClient(LOCAL_URL, LOCAL_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${data.session.access_token}` } },
  })
}

const jwt: Record<'admin' | 'negocio' | 'cliente', SupabaseClient> = {} as never
const sembrados: SeededOrder[] = []
const limpiezas: Array<() => PromiseLike<unknown>> = []

beforeAll(async () => {
  jwt.admin = await sesionDe('admin@e2e.local')
  jwt.negocio = await sesionDe('negocio@e2e.local')
  jwt.cliente = await sesionDe('cliente@e2e.local')
})

afterEach(async () => {
  for (const limpiar of limpiezas.splice(0).reverse()) await limpiar()
  while (sembrados.length) {
    const s = sembrados.pop()
    if (s) {
      await db.from('order_review_dismissals').delete().eq('order_id', s.orderId)
      await db.from('order_event_log').delete().eq('order_id', s.orderId)
      await db.from('reports').delete().eq('order_id', s.orderId)
      await db.from('business_charges').delete().eq('business_id', s.businessId)
      await cleanup(s)
    }
  }
})

/** Un pago único confirmado por el negocio, del cliente e2e. */
async function pagoUnicoConfirmado() {
  const seed = await seedPrepaidOrder({
    paymentIntent: 'pending_yape',
    status: 'pending_acceptance',
    source: 'customer_pwa',
  })
  sembrados.push(seed)
  await db.from('orders').update({ customer_user_id: CUSTOMER }).eq('id', seed.orderId)
  await setOrderStatus(seed.orderId, 'confirmed')
  const { error } = await db.rpc('confirm_delivery_payment', {
    p_order_id: seed.orderId,
    p_actor_user_id: seed.userId,
  })
  if (error) throw new Error(`no se pudo confirmar el pago: ${error.message}`)
  return seed
}

/** Lo que una escritura negada no debe tocar. */
async function huella(seed: SeededOrder) {
  const { data: o } = await db
    .from('orders')
    .select('status,cancel_reason,updated_at')
    .eq('id', seed.orderId)
    .single()
  const { data: biz } = await db
    .from('businesses')
    .select('balance_due')
    .eq('id', seed.businessId)
    .single()
  const contar = async (
    tabla: 'business_charges' | 'domain_events' | 'order_event_log',
    col: string,
  ) => {
    const { count } = await db
      .from(tabla)
      .select('*', { count: 'exact', head: true })
      .eq(col, col === 'business_id' ? seed.businessId : seed.orderId)
    return count
  }
  return {
    o,
    biz,
    cargos: await contar('business_charges', 'business_id'),
    eventos: await contar('domain_events', 'aggregate_id'),
    bitacora: await contar('order_event_log', 'order_id'),
  }
}

function negadoPorPrivilegio(error: { code?: string; message?: string } | null) {
  expect(error?.code).toBe('42501')
  expect(error?.message).toContain('permission denied')
}

describe('catálogo', () => {
  it('A. anon no escribe ninguna relación de public', () => {
    expect(escrituraDe('anon')).toEqual({})
  })

  it('B. authenticated escribe solo las 10 tablas con política de dueño, ni por columna', () => {
    expect(escrituraDe('authenticated')).toEqual(ESCRITURA_AUTHENTICATED)
  })

  it('C. los privilegios por defecto de postgres, en public y globales, no dan escritura a los clientes', () => {
    const filas = psql(`
      select a.grantee::regrole::text || ':' || a.privilege_type
        from pg_default_acl d, aclexplode(d.defaclacl) a
       where d.defaclrole = 'postgres'::regrole
         -- 0 = global: vale para las tablas que postgres cree en cualquier esquema, public incluido.
         and d.defaclnamespace in ('public'::regnamespace, 0)
         and d.defaclobjtype = 'r'
         and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
         and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')`)
    expect(filas).toEqual([])
  })
})

describe('con el JWT real de un admin, por PostgREST', () => {
  it('D. cancelar como no_show un pago único confirmado se niega y no deja rastro', async () => {
    const seed = await pagoUnicoConfirmado()
    const antes = await huella(seed)

    const { error } = await jwt.admin
      .from('orders')
      .update({ status: 'cancelled', cancel_reason: 'no_show' })
      .eq('id', seed.orderId)
    negadoPorPrivilegio(error)
    expect(await huella(seed)).toEqual(antes)
  })

  it('E. reabrir un pedido cancelado se niega', async () => {
    const seed = await pagoUnicoConfirmado()
    await setOrderStatus(seed.orderId, 'cancelled')
    const antes = await huella(seed)

    const { error } = await jwt.admin
      .from('orders')
      .update({ status: 'confirmed' })
      .eq('id', seed.orderId)
    negadoPorPrivilegio(error)
    expect(await huella(seed)).toEqual(antes)
  })

  it('F. sacar un pedido de delivered se niega', async () => {
    const seed = await pagoUnicoConfirmado()
    await setOrderStatus(seed.orderId, 'delivered')
    const antes = await huella(seed)

    const { error } = await jwt.admin
      .from('orders')
      .update({ status: 'picked_up' })
      .eq('id', seed.orderId)
    negadoPorPrivilegio(error)
    expect(await huella(seed)).toEqual(antes)
  })

  it('G. insertar en business_charges se niega por privilegio', async () => {
    const seed = await pagoUnicoConfirmado()
    const antes = await huella(seed)

    const { error } = await jwt.admin.from('business_charges').insert({
      business_id: seed.businessId,
      order_id: seed.orderId,
      charge_type: 'refund_charge',
      amount: 53,
      description: 'CAX-001: no debería entrar',
    })
    negadoPorPrivilegio(error)
    expect(await huella(seed)).toEqual(antes)
  })

  it('H. tocar businesses.balance_due se niega', async () => {
    const seed = await pagoUnicoConfirmado()
    const antes = await huella(seed)

    const { error } = await jwt.admin
      .from('businesses')
      .update({ balance_due: 0.01 })
      .eq('id', seed.businessId)
    negadoPorPrivilegio(error)
    expect(await huella(seed)).toEqual(antes)
  })

  it('H2. reescribir la cuenta Yape de un negocio (business_payment_qrs) se niega', async () => {
    const leer = async () => {
      const { data, error } = await db
        .from('business_payment_qrs')
        .select('id,business_id,slot,wallet,account_number,account_name,qr_url,updated_at')
        .eq('business_id', E2E.BUSINESS_ID)
        .order('slot')
      if (error) throw new Error(`no se pudo leer business_payment_qrs: ${error.message}`)
      return data
    }
    const antes = await leer()
    expect(antes.length).toBeGreaterThan(0)
    // Si la negativa fallara, la semilla e2e no se queda con la cuenta cambiada.
    limpiezas.push(async () => {
      for (const fila of antes) {
        await db.from('business_payment_qrs').upsert(fila, { onConflict: 'id' })
      }
    })

    const { error } = await jwt.admin
      .from('business_payment_qrs')
      .update({ account_number: '999999999', account_name: 'Cuenta ajena' })
      .eq('business_id', E2E.BUSINESS_ID)
    negadoPorPrivilegio(error)
    expect(await leer()).toEqual(antes)
  })
})

describe('sin regresión con JWT reales', () => {
  it('I. el admin lee orders y actualiza address_directory', async () => {
    const seed = await pagoUnicoConfirmado()
    const { data: leidos, error: readErr } = await jwt.admin
      .from('orders')
      .select('id,status')
      .eq('id', seed.orderId)
    expect(readErr).toBeNull()
    expect(leidos).toHaveLength(1)

    const { data: dir, error: insErr } = await db
      .from('address_directory')
      .insert({ phone: '999000444', reference: 'CAX-001 antes', source: 'admin_curated' })
      .select('id')
      .single()
    if (insErr) throw new Error(`seed address_directory failed: ${insErr.message}`)
    limpiezas.push(() => db.from('address_directory').delete().eq('id', dir.id))

    const { data: upd, error } = await jwt.admin
      .from('address_directory')
      .update({ reference: 'CAX-001 después' })
      .eq('id', dir.id)
      .select('reference')
    expect(error).toBeNull()
    expect(upd).toEqual([{ reference: 'CAX-001 después' }])
  })

  it('J. el dueño hace upsert en business_schedule y crea y borra un menu_items', async () => {
    const { data: fila } = await db
      .from('business_schedule')
      .select('*')
      .eq('business_id', E2E.BUSINESS_ID)
      .order('day_of_week')
      .limit(1)
      .single()
    expect(fila).not.toBeNull()
    const { id: _id, updated_at: _u, ...mismo } = fila as Record<string, unknown>
    const { error: upsErr } = await jwt.negocio
      .from('business_schedule')
      .upsert(mismo, { onConflict: 'business_id,day_of_week' })
    expect(upsErr).toBeNull()

    const { data: item, error: insErr } = await jwt.negocio
      .from('menu_items')
      .insert({
        business_id: E2E.BUSINESS_ID,
        category_id: E2E_CATEGORY,
        name: 'CAX-001 plato de prueba',
        base_price: 10,
        is_available: false,
      })
      .select('id')
      .single()
    expect(insErr).toBeNull()
    limpiezas.push(() => db.from('menu_items').delete().eq('id', String(item?.id)))
    const { error: delErr } = await jwt.negocio
      .from('menu_items')
      .delete()
      .eq('id', String(item?.id))
    expect(delErr).toBeNull()
    const { count } = await db
      .from('menu_items')
      .select('*', { count: 'exact', head: true })
      .eq('id', String(item?.id))
    expect(count).toBe(0)
  })

  it('K. el cliente inserta, actualiza y borra customer_addresses, y customer_address_save funciona', async () => {
    const { data: dir, error: insErr } = await jwt.cliente
      .from('customer_addresses')
      .insert({ user_id: CUSTOMER, label: 'Otro', reference: 'CAX-001 directa' })
      .select('id')
      .single()
    expect(insErr).toBeNull()
    limpiezas.push(() => db.from('customer_addresses').delete().eq('id', String(dir?.id)))

    const { error: updErr } = await jwt.cliente
      .from('customer_addresses')
      .update({ reference: 'CAX-001 directa 2' })
      .eq('id', String(dir?.id))
    expect(updErr).toBeNull()
    const { error: delErr } = await jwt.cliente
      .from('customer_addresses')
      .delete()
      .eq('id', String(dir?.id))
    expect(delErr).toBeNull()

    const { data: id, error: rpcErr } = await (
      jwt.cliente.rpc as unknown as (
        f: string,
        a: Record<string, unknown>,
      ) => PromiseLike<{ data: unknown; error: { message: string } | null }>
    )('customer_address_save', {
      p_id: null,
      p_label: 'Otro',
      p_line: null,
      p_reference: 'CAX-001 por RPC',
      p_lat: null,
      p_lng: null,
      p_location_confirmed_at: null,
      p_location_accuracy_m: null,
      p_make_default: false,
    })
    expect(rpcErr).toBeNull()
    expect(typeof id).toBe('string')
    limpiezas.push(() => db.from('customer_addresses').delete().eq('id', String(id)))
  })

  it('L. el cliente descarta la reseña de su pedido (order_review_dismissals)', async () => {
    const seed = await pagoUnicoConfirmado()
    const { error } = await jwt.cliente
      .from('order_review_dismissals')
      .insert({ order_id: seed.orderId, customer_user_id: CUSTOMER })
    expect(error).toBeNull()
  })
})
