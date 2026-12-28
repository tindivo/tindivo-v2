/**
 * C1C-002 · El pedido solo nace con el total que el cliente confirmó (0316).
 *
 * Entre la última cotización y la creación puede cambiar un precio, el envío o una promoción. Con `expectedTotal` en el
 * cuerpo, `create_order_idempotently` compara el total que acaba de guardar con ese y, si no es el mismo, deshace todo:
 * ni pedido, ni promoción reservada, ni clave gastada. Sin el campo (la web y las apps de hoy) nada cambia.
 *
 * Todo va por las rutas reales, cotización incluida. «Intercalado» quiere decir que el cambio entra cuando la ruta ya
 * pasó sus comprobaciones y justo antes de llamar a la base: es el hueco que ninguna comprobación anterior cierra.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PATCH as patchSettings } from '../../app/api/v1/admin/settings/route'
import { POST as postQuote } from '../../app/api/v1/customer/checkout/quote/route'
import { POST as postOrder } from '../../app/api/v1/customer/orders/route'
import { E2E } from '../../scripts/e2e-fixtures'
import { localClient as db, patchAppSettingRaw } from './helpers/local-db'

const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
const LOCAL_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'
process.env.NEXT_PUBLIC_SUPABASE_URL ??= LOCAL_URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= LOCAL_ANON_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY ??= LOCAL_SERVICE_ROLE_KEY

const CLAVE = 'test-password-12345'
const NOMBRE = 'Vecino Total'
const PLATO = 'ZZ Test total confirmado'
const PIN = { lat: -9.151, lng: -78.28 }
const SUPABASE_DIR = join(__dirname, '../../../../supabase')
const MIGRACION = '0316_an_order_is_born_only_at_the_confirmed_total'

interface Cliente {
  id: string
  tel9: string
  token: string
}
interface Respuesta {
  status: number
  // biome-ignore lint/suspicious/noExplicitAny: cuerpo JSON de una respuesta de prueba
  body: any
  headers: Headers
}

const clientes: Cliente[] = []
const ajustes = new Map<string, unknown>()
let platoId = ''

/** `confiable`: con una entrega anterior, así que puede pagar al recibir. */
async function crearCliente(confiable = false): Promise<Cliente> {
  const tel9 = `9${Math.floor(10_000_000 + Math.random() * 89_999_999)}`
  const email = `total-${tel9}@integration.local`
  const { data, error } = await db.auth.admin.createUser({
    email,
    password: CLAVE,
    email_confirm: true,
    user_metadata: { full_name: NOMBRE },
  })
  if (error) throw new Error(error.message)
  await db
    .from('customer_profiles')
    .insert({
      user_id: data.user.id,
      full_name: NOMBRE,
      phone: `+51${tel9}`,
      phone_verified_at: new Date().toISOString(),
    })
    .throwOnError()
  const anon = createClient(LOCAL_URL, LOCAL_ANON_KEY, { auth: { persistSession: false } })
  const { data: s, error: serr } = await anon.auth.signInWithPassword({ email, password: CLAVE })
  if (serr || !s.session) throw new Error(`entrar falló: ${serr?.message}`)
  const c = { id: data.user.id, tel9, token: s.session.access_token }
  clientes.push(c)
  if (confiable) {
    const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    const shortId = Array.from({ length: 8 }, () => letras[Math.floor(Math.random() * 32)]).join('')
    await db
      .from('orders')
      .insert({
        business_id: E2E.BUSINESS_ID,
        customer_user_id: c.id,
        short_id: shortId,
        customer_phone: tel9,
        order_amount: 30,
        delivery_fee: 0,
        payment_intent: 'pending_cash',
        status: 'delivered',
      })
      .throwOnError()
  }
  return c
}

async function llamar(
  handler: (req: Request) => Promise<Response>,
  c: Cliente,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Respuesta> {
  const res = await handler(
    new Request('http://localhost:3001/api/v1/x', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${c.token}`,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  )
  return { status: res.status, body: await res.json(), headers: res.headers }
}

const recojo = { deliveryMethod: 'pickup', pickupTiming: 'later' }
const domicilio = { deliveryMethod: 'delivery', coordinates: PIN }
const linea = () => [{ menuItemId: platoId, quantity: 1 }]

/** El total que el cliente ve y confirma. */
async function cotizar(c: Cliente, extra: object = domicilio): Promise<string> {
  const r = await llamar(postQuote, c, {
    businessId: E2E.BUSINESS_ID,
    items: linea(),
    ...extra,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body.data.total
}

function crear(
  c: Cliente,
  extra: Record<string, unknown> = {},
  key: string = crypto.randomUUID(),
): Promise<Respuesta> {
  const entrega =
    extra.deliveryMethod === 'pickup'
      ? {}
      : { ...domicilio, deliveryAddress: 'Jr. Total 1', deliveryReference: 'Portón azul, prueba' }
  return llamar(
    postOrder,
    c,
    {
      businessId: E2E.BUSINESS_ID,
      paymentIntent: 'prepaid',
      customerName: NOMBRE,
      customerPhone: c.tel9,
      items: linea(),
      ...entrega,
      ...extra,
    },
    { 'idempotency-key': key },
  )
}

/** Ejecuta `cambio` cuando la ruta ya decidió crear y antes de que la petición llegue a la base. */
async function intercalando(
  cambio: () => PromiseLike<unknown>,
  accion: () => Promise<Respuesta>,
): Promise<Respuesta> {
  const red = globalThis.fetch
  let hecho = false
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    const destino = String(url instanceof Request ? url.url : url)
    if (!hecho && destino.includes('/rpc/create_order_idempotently')) {
      hecho = true
      await cambio()
    }
    return red(url, init)
  })
  try {
    const r = await accion()
    expect(hecho, 'la petición no llegó a la base: el cambio no se intercaló').toBe(true)
    return r
  } finally {
    vi.unstubAllGlobals()
  }
}

const precio = (base_price: number) =>
  db.from('menu_items').update({ base_price }).eq('id', platoId).throwOnError()

/** Cambia un ajuste y recuerda el que había, para reponerlo al terminar la prueba. */
async function ajustar(key: string, value: unknown) {
  if (!ajustes.has(key)) {
    const { data } = await db.from('app_settings').select('value').eq('key', key).maybeSingle()
    ajustes.set(key, data?.value ?? null)
  }
  await db
    .from('app_settings')
    .upsert({ key, value: value as never }, { onConflict: 'key' })
    .throwOnError()
}

const promo = (active: boolean) =>
  ajustar('promo_free_delivery', {
    code: 'zz_test_total',
    active,
    from: '2000-01-01',
    to: '2099-12-31',
    max_redemptions: 100,
  })

/** Los pedidos del cliente, sin la entrega anterior del confiable. */
async function pedidos(c: Cliente) {
  const { data } = await db
    .from('orders')
    .select('id,order_amount,delivery_fee,change_to_give')
    .eq('customer_user_id', c.id)
    .neq('status', 'delivered')
    .throwOnError()
  return data ?? []
}

async function claves(tabla: 'creation_idempotency' | 'idempotency_keys', c: Cliente) {
  const { data } = await db.from(tabla).select('key').eq('user_id', c.id).throwOnError()
  return data?.length
}

async function reservas(c: Cliente) {
  const { data } = await db
    .from('promo_redemptions')
    .select('status')
    .eq('customer_user_id', c.id)
    .throwOnError()
  return data?.length
}

/** 409 con su razón, el total de ahora en el texto, y ni rastro en la base. */
async function esperarRechazo(r: Respuesta, c: Cliente, ahora: string) {
  expect(r.status, JSON.stringify(r.body)).toBe(409)
  expect(r.headers.get('content-type')).toContain('application/problem+json')
  expect(r.body).toMatchObject({ code: 'conflict', reason: 'total_changed' })
  expect(r.body.detail).toContain(`S/ ${ahora}`)
  expect(await pedidos(c)).toEqual([])
  expect(await claves('creation_idempotency', c), 'gastó la clave').toBe(0)
  expect(await claves('idempotency_keys', c), 'gastó la clave (tabla anterior)').toBe(0)
  expect(await reservas(c), 'gastó la promoción').toBe(0)
}

async function esperarPedido(r: Respuesta, c: Cliente, total: string) {
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  const filas = await pedidos(c)
  expect(filas).toHaveLength(1)
  expect(filas[0]?.id).toBe(r.body.data.id)
  expect((Number(filas[0]?.order_amount) + Number(filas[0]?.delivery_fee)).toFixed(2)).toBe(total)
}

beforeAll(async () => {
  await db.from('menu_items').delete().eq('name', PLATO)
  const { data } = await db
    .from('menu_items')
    .insert({
      business_id: E2E.BUSINESS_ID,
      category_id: E2E.CATEGORY_ID,
      name: PLATO,
      base_price: 30,
      is_available: true,
    })
    .select('id')
    .single()
    .throwOnError()
  platoId = data.id
})

afterEach(async () => {
  // Los ajustes, primero: si algo de abajo falla, no se quedan cambiados para las demás suites.
  for (const [key, value] of ajustes) {
    if (value === null) await db.from('app_settings').delete().eq('key', key)
    else
      await db
        .from('app_settings')
        .update({ value: value as never, updated_by: null })
        .eq('key', key)
  }
  ajustes.clear()
  await db
    .from('menu_items')
    .update({ base_price: 30, free_delivery_until: null })
    .eq('id', platoId)
  for (const c of clientes.splice(0)) {
    const { data } = await db.from('orders').select('id').eq('customer_user_id', c.id)
    const ids = (data ?? []).map((o) => o.id)
    if (ids.length > 0) {
      await db.from('promo_redemptions').delete().in('order_id', ids)
      await db.from('business_charges').delete().in('order_id', ids)
      await db.from('domain_events').delete().in('aggregate_id', ids)
      await db.from('order_event_log').delete().in('order_id', ids)
      await db.from('customer_order_items').delete().in('order_id', ids)
      await db.from('orders').delete().in('id', ids)
    }
    await db.from('creation_idempotency').delete().eq('user_id', c.id)
    await db.from('idempotency_keys').delete().eq('user_id', c.id)
    await db.from('customer_profiles').delete().eq('user_id', c.id)
    await db.from('users').delete().eq('id', c.id)
    await db.auth.admin.deleteUser(c.id)
  }
})

afterAll(async () => {
  await db.from('menu_items').delete().eq('id', platoId)
})

describe('el mismo total: el pedido nace y vale lo confirmado', () => {
  it('a domicilio con prepago', async () => {
    const c = await crearCliente()
    const total = await cotizar(c)
    await esperarPedido(await crear(c, { expectedTotal: total }), c, total)
  })

  it('a domicilio en efectivo, con su vuelto', async () => {
    const c = await crearCliente(true)
    const total = await cotizar(c)
    const efectivo = { paymentIntent: 'pending_cash', cashPayingWith: 50 }
    await esperarPedido(await crear(c, { ...efectivo, expectedTotal: total }), c, total)
    expect(Number((await pedidos(c))[0]?.change_to_give)).toBe(50 - Number(total))
  })

  it('un recojo', async () => {
    const c = await crearCliente()
    const total = await cotizar(c, recojo)
    expect(total).toBe('30.00')
    await esperarPedido(await crear(c, { ...recojo, expectedTotal: total }), c, total)
  })

  it('con la promoción de lanzamiento, que queda reservada', async () => {
    await promo(true)
    const c = await crearCliente()
    const total = await cotizar(c)
    expect(total).toBe('30.00')
    await esperarPedido(await crear(c, { expectedTotal: total }), c, total)
    expect(await reservas(c)).toBe(1)
  })
})

describe('otro total: no nace nada y la misma clave sigue sirviendo', () => {
  it('sube el precio de un plato; con el total nuevo, la misma clave crea el pedido', async () => {
    const c = await crearCliente()
    const key = crypto.randomUUID()
    const visto = await cotizar(c)
    const r = await intercalando(
      () => precio(34.5),
      () => crear(c, { expectedTotal: visto }, key),
    )
    const ahora = await cotizar(c)
    expect(Number(ahora)).toBe(Number(visto) + 4.5)
    await esperarRechazo(r, c, ahora)
    await esperarPedido(await crear(c, { expectedTotal: ahora }, key), c, ahora)
  })

  it('baja el precio: también se confirma otra vez', async () => {
    const c = await crearCliente()
    const visto = await cotizar(c)
    const r = await intercalando(
      () => precio(25),
      () => crear(c, { expectedTotal: visto }),
    )
    await esperarRechazo(r, c, await cotizar(c))
  })

  it('sube el envío', async () => {
    const c = await crearCliente()
    const visto = await cotizar(c)
    const r = await intercalando(
      () => ajustar('delivery_bands', { near: 6, far: 9 }),
      () => crear(c, { expectedTotal: visto }),
    )
    expect(await cotizar(c)).toBe('36.00')
    await esperarRechazo(r, c, '36.00')
  })

  it('se acaba la promoción de lanzamiento', async () => {
    await promo(true)
    const c = await crearCliente()
    const visto = await cotizar(c)
    const r = await intercalando(
      () => promo(false),
      () => crear(c, { expectedTotal: visto }),
    )
    const ahora = await cotizar(c)
    expect(Number(ahora)).toBeGreaterThan(Number(visto))
    await esperarRechazo(r, c, ahora)
  })

  it('con la promoción viva y otro precio, la reserva se deshace y sirve en el siguiente intento', async () => {
    await promo(true)
    const c = await crearCliente()
    const visto = await cotizar(c)
    const r = await intercalando(
      () => precio(31),
      () => crear(c, { expectedTotal: visto }),
    )
    await esperarRechazo(r, c, '31.00')
    await esperarPedido(await crear(c, { expectedTotal: '31.00' }), c, '31.00')
    expect(await reservas(c)).toBe(1)
  })

  it('se acaba el envío gratis del plato', async () => {
    const hasta = (free_delivery_until: string | null) =>
      db.from('menu_items').update({ free_delivery_until }).eq('id', platoId).throwOnError()
    await hasta('2099-12-31')
    const c = await crearCliente()
    const visto = await cotizar(c)
    expect(visto).toBe('30.00')
    const r = await intercalando(
      () => hasta(null),
      () => crear(c, { expectedTotal: visto }),
    )
    const ahora = await cotizar(c)
    expect(Number(ahora)).toBeGreaterThan(30)
    await esperarRechazo(r, c, ahora)
  })

  it('en efectivo, aunque el billete siga alcanzando', async () => {
    const c = await crearCliente(true)
    const visto = await cotizar(c)
    const efectivo = { paymentIntent: 'pending_cash', cashPayingWith: 50 }
    const r = await intercalando(
      () => precio(31),
      () => crear(c, { ...efectivo, expectedTotal: visto }),
    )
    await esperarRechazo(r, c, await cotizar(c))
  })

  it('en un recojo', async () => {
    const c = await crearCliente()
    const visto = await cotizar(c, recojo)
    const r = await intercalando(
      () => precio(32),
      () => crear(c, { ...recojo, expectedTotal: visto }),
    )
    await esperarRechazo(r, c, '32.00')
  })
})

describe('sin el campo, como hasta ahora', () => {
  it('el pedido nace con el precio nuevo', async () => {
    const c = await crearCliente()
    const r = await intercalando(
      () => precio(34.5),
      () => crear(c),
    )
    await esperarPedido(r, c, await cotizar(c))
  })
})

describe('la misma clave de un pedido que ya nació', () => {
  it('devuelve ese pedido aunque el precio cambie: con el total de antes, con el nuevo y sin total', async () => {
    const c = await crearCliente()
    const key = crypto.randomUUID()
    const visto = await cotizar(c)
    const primero = await crear(c, { expectedTotal: visto }, key)
    await precio(40)
    const ahora = await cotizar(c)
    for (const extra of [{ expectedTotal: visto }, { expectedTotal: ahora }, {}]) {
      const r = await crear(c, extra, key)
      expect(r.body, JSON.stringify(extra)).toEqual(primero.body)
      expect(r.headers.get('idempotency-replayed')).toBe('true')
      await esperarPedido(r, c, visto)
    }
  })

  it('con cualquier otro dato distinto sigue siendo un conflicto de clave', async () => {
    const c = await crearCliente()
    const key = crypto.randomUUID()
    const visto = await cotizar(c)
    await crear(c, { expectedTotal: visto }, key)
    const r = await crear(c, { expectedTotal: visto, customerNotes: 'otra cosa' }, key)
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('idempotency_conflict')
  })

  it('dos envíos a la vez, uno con un total viejo: nace un solo pedido y con el total de ahora', async () => {
    const c = await crearCliente()
    const key = crypto.randomUUID()
    const visto = await cotizar(c)
    await precio(33)
    const ahora = await cotizar(c)
    const [viejo, bueno] = await Promise.all([
      crear(c, { expectedTotal: visto }, key),
      crear(c, { expectedTotal: ahora }, key),
    ])
    await esperarPedido(bueno, c, ahora)
    // Si entró primero, se rechaza; si llegó después, recibe el pedido que ya existe.
    if (viejo.status === 201) expect(viejo.body.data.id).toBe(bueno.body.data.id)
    else expect(viejo.body.reason).toBe('total_changed')
  })
})

describe('fracciones de céntimo: la cotización da el total que se guarda', () => {
  // La tarifa es el único importe del total que no sale de una columna `numeric(10,2)`: está en un JSON.
  // `Math.round(1.005 * 100)` da 100, porque la cuenta sale 100.49999…; la base guarda 1.01.
  it.each([
    ['2.005', 2.01],
    ['1.005', 1.01],
    ['2.004', 2],
    ['8.325', 8.33],
    ['2.00499999999999999999', 2],
    ['"2.005"', 2.01],
  ])('tarifa de envío %s: se cobra %d y el pedido nace', async (near, guardado) => {
    await ajustar('delivery_bands', { near: 2, far: 2.5 })
    await patchAppSettingRaw('delivery_bands', `{"near": ${near}, "far": 2.5}`)
    const c = await crearCliente()
    const total = await cotizar(c)
    await esperarPedido(await crear(c, { expectedTotal: total }), c, total)
    expect(Number((await pedidos(c))[0]?.delivery_fee)).toBe(guardado)
  })

  it('el panel no deja guardar una tarifa con fracción de céntimo', async () => {
    await ajustar('delivery_bands', { near: 2, far: 2.5 })
    const admin = await crearCliente()
    await db.from('user_roles').insert({ user_id: admin.id, role: 'admin' }).throwOnError()
    const guardar = (near: number) =>
      llamar(patchSettings, admin, { key: 'delivery_bands', value: { near, far: 2.5 } })
    const mal = await guardar(1.005)
    expect(mal.status).toBe(422)
    expect(mal.body.errors).toEqual([{ field: 'near', message: 'Máximo dos decimales' }])
    expect((await guardar(1.05)).status).toBe(200)
    const { data } = await db
      .from('app_settings')
      .select('value')
      .eq('key', 'delivery_bands')
      .single()
      .throwOnError()
    expect(data.value).toEqual({ near: 1.05, far: 2.5 })
  })

  it('con el envío regalado, la fracción de la tarifa no cuenta', async () => {
    await ajustar('delivery_bands', { near: 2.005, far: 2.5 })
    await promo(true)
    const c = await crearCliente()
    expect(await cotizar(c)).toBe('30.00')
    await esperarPedido(await crear(c, { expectedTotal: '30.00' }), c, '30.00')
  })

  it('un precio y una opción con fracción se redondean al guardarse, antes de sumar', async () => {
    const opcion = (additional_price: number) =>
      db
        .from('menu_modifier_options')
        .update({ additional_price })
        .eq('id', E2E.MODOPT_QUESO_ID)
        .throwOnError()
    const { data: antes } = await db
      .from('menu_modifier_options')
      .select('additional_price')
      .eq('id', E2E.MODOPT_QUESO_ID)
      .single()
      .throwOnError()
    await precio(10.005)
    await opcion(3.005)
    try {
      const c = await crearCliente()
      const items = [
        { menuItemId: platoId, quantity: 3 },
        { menuItemId: E2E.ITEM_POLLO_ID, quantity: 3, modifiers: [E2E.MODOPT_QUESO_ID] },
      ]
      const total = await cotizar(c, { ...recojo, items })
      // (10.01 + 45.00 + 3.01) por 3.
      expect(total).toBe('174.06')
      await esperarPedido(await crear(c, { ...recojo, items, expectedTotal: total }), c, total)
    } finally {
      await opcion(Number(antes.additional_price))
    }
  })
})

describe('el campo en el contrato', () => {
  it.each([
    30,
    '30',
    '30.5',
    '-30.00',
    '30,00',
    '',
  ])('%j no vale: 422 y ningún pedido', async (expectedTotal) => {
    const c = await crearCliente()
    const r = await crear(c, { expectedTotal })
    expect(r.status).toBe(422)
    expect(r.body.errors[0].field).toBe('expectedTotal')
    expect(await pedidos(c)).toEqual([])
  })
})

describe('aplicar y revertir la 0316', () => {
  const FIRMA = `select 'fn ' || md5(replace(prosrc, E'\\r', '')) || ' ' || proacl::text || ' ' || proconfig::text || ' ' || prosecdef
      from pg_proc where proname = 'create_order_idempotently';`
  const leer = (ruta: string) => readFileSync(join(SUPABASE_DIR, ruta), 'utf8')
  const sql = (texto: string) =>
    execFileSync(
      'docker',
      [
        ...['exec', '-i', 'supabase_db_zpnipajgwfthxhdtzhly', 'psql', '-U', 'postgres', '-qAt'],
        ...['-v', 'ON_ERROR_STOP=1', '-f', '-'],
      ],
      { input: texto, encoding: 'utf8', stdio: 'pipe' },
    )
      .split(/\r?\n/)
      .filter((l) => /^(fn|pedido|tarifas) /.test(l))

  it('el rollback vuelve a la 0281, que no mira el total; aplicar otra vez la repone', async () => {
    const c = await crearCliente()
    const args = JSON.stringify({
      p_customer_user_id: c.id,
      p_business_id: E2E.BUSINESS_ID,
      p_delivery_method: 'pickup',
      p_payment_intent: 'prepaid',
      p_customer_name: NOMBRE,
      p_customer_phone: c.tel9,
      p_items: [{ menu_item_id: platoId, quantity: 1, modifiers: [] }],
      p_pickup_timing: 'later',
      expected_total: '29.00',
    })
    const pedir = `select 'pedido ' || (public.create_order_idempotently('${c.id}', 'create_order',
        gen_random_uuid(), 'x', '${args}'::jsonb) -> 'data' ->> 'total');`
    const rollback = leer(`rollbacks/${MIGRACION}.rollback.sql`)
    const migracion = leer(`migrations/${MIGRACION}.sql`)
    const [puesta, revertida, pedido, de0281, repuesta] = sql(
      [
        ...['begin;', FIRMA, rollback, rollback, FIRMA, pedir],
        ...[leer('migrations/0281_el_pedido_guarda_su_plataforma.sql'), FIRMA],
        ...[migracion, migracion, FIRMA, 'rollback;'],
      ].join('\n'),
    )
    expect(pedido).toBe('pedido 30.00')
    expect(revertida).toBe(de0281)
    expect(revertida).not.toBe(puesta)
    expect(repuesta).toBe(puesta)
    expect(() => sql(pedir)).toThrow(/total_changed/)
  })

  it.each([
    ['2.005', '2.01', 'pedido 2.01 17.99'],
    ['2.004', '2.00', 'pedido 2.00 18.00'],
    ['"+0x10"', '16.00', 'pedido 16.00 4.00'],
    ['"1.5"', '1.50', 'pedido 1.50 18.50'],
    ['2.50', '2.50', 'pedido 2.50 17.50'],
  ])('una tarifa guardada como %s pasa a ser %s y se cobra lo mismo que antes', async (near, limpia, despues) => {
    const c = await crearCliente(true)
    const args = JSON.stringify({
      p_customer_user_id: c.id,
      p_business_id: E2E.BUSINESS_ID,
      p_delivery_method: 'delivery',
      p_payment_intent: 'pending_cash',
      p_client_pays_with: 50,
      p_customer_name: NOMBRE,
      p_customer_phone: c.tel9,
      p_delivery_address: 'Jr. Total 1',
      p_delivery_reference: 'Portón azul, prueba',
      p_delivery_lat: PIN.lat,
      p_delivery_lng: PIN.lng,
      p_items: [{ menu_item_id: platoId, quantity: 1, modifiers: [] }],
    })
    const pedir = `select from public.create_order_idempotently('${c.id}', 'create_order', gen_random_uuid(), 'x',
        '${args}'::jsonb);
      select 'pedido ' || delivery_fee || ' ' || change_to_give from public.orders
       where customer_user_id = '${c.id}' and status <> 'delivered';`
    const guardada = `'{"near": ${near}, "far": "abc", "otra": 1.005}'`
    const [antes, tarifas, ahora] = sql(
      [
        'begin;',
        `update public.app_settings set value = ${guardada} where key = 'delivery_bands';`,
        ...['savepoint a;', pedir, 'rollback to a;', leer(`migrations/${MIGRACION}.sql`)],
        `select 'tarifas ' || value::text from public.app_settings where key = 'delivery_bands';`,
        ...[pedir, 'rollback;'],
      ].join('\n'),
    )
    expect(tarifas).toBe(`tarifas {"far": "abc", "near": ${limpia}, "otra": 1.005}`)
    expect(ahora).toBe(despues)
    expect(antes?.split(' ')[1], 'cambió lo que se cobra').toBe(ahora?.split(' ')[1])
  })

  it.each([
    '{}',
    '{"near": "abc", "far": null}',
    'null',
    '[1.005]',
    '"x"',
  ])('con las tarifas guardadas como %s, entra y las deja como están', (guardadas) => {
    const VER = `select 'tarifas ' || value::text from public.app_settings where key = 'delivery_bands';`
    const [antes, despues] = sql(
      [
        'begin;',
        `update public.app_settings set value = '${guardadas}' where key = 'delivery_bands';`,
        ...[VER, leer(`migrations/${MIGRACION}.sql`), VER, 'rollback;'],
      ].join('\n'),
    )
    expect(antes).toMatch(/^tarifas ./)
    expect(despues).toBe(antes)
  })
})
