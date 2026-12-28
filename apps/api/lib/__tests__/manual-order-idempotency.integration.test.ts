/**
 * El pedido manual de la cajera no se duplica al reintentar (0311), por la capa HTTP real:
 * handler + JWT de los negocios del seed e2e + base local.
 *
 * QUÉ AMARRA
 *  · Dos envíos con la misma `Idempotency-Key`, seguidos o a la vez, crean UN pedido y devuelven el mismo.
 *  · La misma clave con otros datos es 409 `conflict` y no crea nada (no `idempotency_conflict`: CAX-B-004).
 *  · Si el pedido de esa clave ya se canceló, también es 409: un 201 diría «creado» sin pedido vivo.
 *  · Con la cancelación en curso, el reintento la espera: confirmada, 409; deshecha, el mismo pedido (CAX-A-002).
 *  · Los datos opcionales (zona, pago mixto, vuelto, dirección elegida) llegan enteros al pedido.
 *  · Un rechazo no consume la clave: corregir y reenviar con ella crea el pedido.
 *  · La clave es del usuario: la misma en dos negocios son dos pedidos.
 *  · Sin clave válida no se crea nada: un pedido sin ella no se podría reintentar sin riesgo.
 *  · Un pedido que creó la API anterior, sin clave, no se duplica al reintentarlo aquí: un aviso y nada creado. El
 *    siguiente toque sí crea, y dos pedidos iguales hechos con esta API no avisan nunca (CAX-B-006).
 *  · Ese aviso es del envío que lo recibió: ninguna otra caja crea por él. El panel actual lo confirma con
 *    `previousNotice`; al anterior, que no lo manda, se le reconoce por su sesión (CAX-A-006).
 *  · `GET /business/orders/attempts/{key}` dice qué hizo cada clave, solo a su negocio (CAX-D-006).
 */
import { createClient } from '@supabase/supabase-js'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
const LOCAL_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'
process.env.NEXT_PUBLIC_SUPABASE_URL ??= LOCAL_URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= LOCAL_ANON_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY ??= LOCAL_SERVICE_ROLE_KEY

import { ManualOrderAttemptSchema } from '@tindivo/contracts'
import { GET as consultarIntento } from '../../app/api/v1/business/orders/attempts/[key]/route'
import { POST } from '../../app/api/v1/business/orders/route'
import { E2E as FIXTURES } from '../../scripts/e2e-fixtures'
import { localClient as db } from './helpers/local-db'
import { sesionRetenida } from './helpers/psql-session'

/** Prefijo que barre `PREFIJO_TELEFONO_EDICION` del globalSetup; `manual-order-edit` usa desde el 101. */
let tel = 700
const nextTel = () => `987654${++tel}`
const telefonos: string[] = []
const claves: string[] = []
/** `a2` es otra sesión de la misma cuenta que `a`: la segunda caja. */
const tokens = { a: '', a2: '', b: '' }

async function entrar(email: string): Promise<string> {
  const anon = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await anon.auth.signInWithPassword({
    email,
    password: FIXTURES.PASSWORD,
  })
  if (error || !data.session) throw new Error(`No se pudo entrar como ${email}: ${error?.message}`)
  return data.session.access_token
}

function pedido(extra: Record<string, unknown> = {}) {
  const customerPhone = nextTel()
  telefonos.push(customerPhone)
  return {
    deliveryMethod: 'delivery',
    paymentIntent: 'pending_cash',
    deliveryDistanceBand: 'near',
    customerName: 'Vecino Reintento',
    customerPhone,
    deliveryReference: 'Porton verde frente al parque',
    prepTimeMinutes: 20,
    totalAmount: 30,
    ...extra,
  }
}

function clave(): string {
  const key = crypto.randomUUID()
  claves.push(key)
  return key
}

async function enviar(body: unknown, key: string | null, token = tokens.a) {
  const res = await POST(
    new Request(`${LOCAL_URL}/api/v1/business/orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        ...(key === null ? {} : { 'idempotency-key': key }),
      },
      body: JSON.stringify(body),
    }),
  )
  const json = (await res.json()) as {
    data?: { id: string; shortId: string; replayed: boolean }
    code?: string
    detail?: string
    previousShortId?: string
  }
  return { ...json, status: res.status, replayed: res.headers.get('idempotency-replayed') }
}

async function pedidosDe(phone: string): Promise<string[]> {
  const { data, error } = await db.from('orders').select('id').eq('customer_phone', phone)
  if (error) throw new Error(error.message)
  return data.map((o) => o.id)
}

async function usosDeDireccion(phone: string): Promise<number[]> {
  const { data, error } = await db.from('address_directory').select('times_used').eq('phone', phone)
  if (error) throw new Error(error.message)
  return data.map((d) => d.times_used)
}

beforeAll(async () => {
  tokens.a = await entrar(FIXTURES.BUSINESS_EMAIL)
  tokens.a2 = await entrar(FIXTURES.BUSINESS_EMAIL)
  tokens.b = await entrar(FIXTURES.BUSINESS_2_EMAIL)
})

afterEach(async () => {
  for (const phone of telefonos.splice(0)) {
    for (const id of await pedidosDe(phone)) {
      await db.from('creation_idempotency').delete().eq('resource_id', id)
      await db.from('domain_events').delete().eq('aggregate_id', id)
      await db.from('order_event_log').delete().eq('order_id', id)
      await db.from('orders').delete().eq('id', id)
    }
    await db.from('address_directory').delete().eq('phone', phone)
  }
})

afterAll(async () => {
  if (claves.length) await db.from('creation_idempotency').delete().in('key', claves)
})

describe('POST /business/orders · reintentos de la cajera', () => {
  it('el reintento con la misma clave devuelve el mismo pedido y no crea otro', async () => {
    const body = pedido()
    const key = clave()

    const primero = await enviar(body, key)
    const usos = await usosDeDireccion(body.customerPhone)
    const reintento = await enviar(body, key)

    expect(primero.status, primero.detail).toBe(201)
    expect(await pedidosDe(body.customerPhone)).toEqual([primero.data?.id])
    expect(primero.replayed).toBe('false')
    expect(reintento.status, reintento.detail).toBe(201)
    expect(reintento.replayed).toBe('true')
    expect(primero.data?.replayed).toBe(false)
    expect(reintento.data).toEqual({ ...primero.data, replayed: true })

    // Tampoco se repiten el aviso ni el uso de la dirección.
    const { data: eventos } = await db
      .from('domain_events')
      .select('id')
      .eq('aggregate_id', primero.data?.id as string)
      .eq('event_type', 'OrderCreated')
    expect(eventos).toHaveLength(1)
    expect(usos).toHaveLength(1)
    expect(await usosDeDireccion(body.customerPhone)).toEqual(usos)
  })

  it('cinco envíos a la vez con la misma clave crean un solo pedido', async () => {
    const body = pedido()
    const key = clave()

    const res = await Promise.all(Array.from({ length: 5 }, () => enviar(body, key)))

    expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201, 201])
    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)
    expect(new Set(res.map((r) => r.data?.id)).size).toBe(1)
    expect(res.filter((r) => r.replayed === 'false')).toHaveLength(1)
  })

  it('la misma clave con otro total es un conflicto y no crea nada', async () => {
    const body = pedido()
    const key = clave()
    await enviar(body, key)

    const otro = await enviar({ ...body, totalAmount: 45 }, key)

    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)
    expect(otro.status).toBe(409)
    expect(otro.code).toBe('conflict')
  })

  it('si el pedido de esa clave ya se canceló, no responde «creado»', async () => {
    const body = pedido()
    const key = clave()
    const primero = await enviar(body, key)
    const { error } = await db
      .from('orders')
      .update({ status: 'cancelled' })
      .eq('id', primero.data?.id as string)
    expect(error, error?.message).toBeNull()

    const otro = await enviar(body, key)

    expect(otro.status).toBe(409)
    expect(otro.code).toBe('conflict')
    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)
  })

  it.each([
    ['confirmada', 'COMMIT', 409],
    ['deshecha', 'ROLLBACK', 201],
  ] as const)('con una cancelación en curso, el reintento la espera (%s)', async (_caso, fin, status) => {
    const body = pedido()
    const key = clave()
    const primero = await enviar(body, key)
    const id = primero.data?.id as string

    const { terminado } = await sesionRetenida(
      `replay-${fin}-${id}`,
      `SELECT public.advance_order('${id}', '${FIXTURES.BUSINESS_USER_ID}', 'business', 'cancel',
         '{"reason":"business_cancelled","cancelReasonDetail":"other"}') IS NOT NULL;`,
      fin,
    )
    const inicio = Date.now()
    const reintento = await enviar(body, key)
    const espera = Date.now() - inicio
    await terminado

    expect(reintento.status, JSON.stringify(reintento)).toBe(status)
    expect(espera, 'no esperó a la cancelación').toBeGreaterThan(1000)
    if (fin === 'ROLLBACK') expect(reintento.data).toEqual({ ...primero.data, replayed: true })
    expect(await pedidosDe(body.customerPhone)).toEqual([id])
    const { data: eventos } = await db
      .from('domain_events')
      .select('id')
      .eq('aggregate_id', id)
      .eq('event_type', 'OrderCreated')
    expect(eventos).toHaveLength(1)
  })

  it('la zona, el pago mixto con céntimos, el vuelto y la dirección elegida llegan al pedido', async () => {
    const base = pedido()
    await enviar(base, clave())
    const { data: dir } = await db
      .from('address_directory')
      .select('id')
      .eq('phone', base.customerPhone)
      .single()

    const mixto = {
      ...base,
      paymentIntent: 'pending_mixed',
      deliveryDistanceBand: 'far',
      prepTimeMinutes: 35,
      totalAmount: 30.5,
      yapeAmount: 10.25,
      cashAmount: 20.25,
      clientPaysWith: 50,
      addressDirectoryId: dir?.id,
    }
    const res = await enviar(mixto, clave())
    expect(res.status, res.detail).toBe(201)

    const { data: fila } = await db
      .from('orders')
      .select(
        'delivery_method,payment_intent,delivery_distance_band,delivery_fee_source,prep_time_minutes,order_amount,delivery_fee,yape_amount,cash_amount,client_pays_with,change_to_give,address_directory_id,customer_name,delivery_reference',
      )
      .eq('id', res.data?.id as string)
      .single()
    expect(fila).toMatchObject({
      delivery_method: 'delivery',
      payment_intent: 'pending_mixed',
      delivery_distance_band: 'far',
      delivery_fee_source: 'business',
      prep_time_minutes: 35,
      yape_amount: 10.25,
      cash_amount: 20.25,
      client_pays_with: 50,
      change_to_give: 29.75,
      address_directory_id: dir?.id,
      customer_name: 'Vecino Reintento',
      delivery_reference: 'Porton verde frente al parque',
    })
    expect(Number(fila?.order_amount) + Number(fila?.delivery_fee)).toBe(30.5)
  })

  it('un rechazo no consume la clave: se corrige y se crea con la misma', async () => {
    const body = pedido({ totalAmount: 1 })
    const key = clave()

    // S/ 1 no cubre ni el envío: lo rechaza la función de la base.
    const rechazado = await enviar(body, key)
    expect(rechazado.status).toBe(403)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(0)

    const corregido = await enviar({ ...body, totalAmount: 30 }, key)
    expect(corregido.status, corregido.detail).toBe(201)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)
  })

  it('la clave es del usuario: otro negocio con la misma crea su propio pedido', async () => {
    const key = clave()
    const a = await enviar(pedido(), key)
    const b = await enviar(pedido(), key, tokens.b)

    expect(a.status, a.detail).toBe(201)
    expect(b.status, b.detail).toBe(201)
    expect(b.data?.id).not.toBe(a.data?.id)
  })

  it.each([
    ['sin clave', null],
    ['con una clave que no es UUID', 'key-1734900000000-0.5'],
  ])('%s responde 422 y no crea nada', async (_caso, key) => {
    const body = pedido()
    const res = await enviar(body, key)
    expect(res.status).toBe(422)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(0)
  })
})

/** Los datos de `pedido()` tal como se los pasaba a la base la API de 66658c34: sin clave en ningún sitio. */
const argsApiVieja = (body: ReturnType<typeof pedido>) => ({
  p_business_user_id: FIXTURES.BUSINESS_USER_ID,
  p_delivery_method: 'delivery' as const,
  p_payment_intent: 'pending_cash' as const,
  p_customer_name: body.customerName,
  p_customer_phone: body.customerPhone,
  p_total_amount: body.totalAmount,
  p_prep_time_minutes: 20,
  p_delivery_reference: body.deliveryReference,
  p_delivery_distance_band: 'near' as const,
})
async function crearConApiVieja(body: ReturnType<typeof pedido>) {
  const { data, error } = await db.rpc('create_business_manual_order', argsApiVieja(body))
  if (error) throw new Error(error.message)
  return data as unknown as { id: string; shortId: string }
}
const conNombre = (customerName: string, extra: Record<string, unknown> = {}) =>
  pedido({ customerName, ...extra })
const AVISO =
  /¿Ya lo registraste\? Mira en Pedidos o Historial: #\w{8} \(S\/ [\d.]+\).*Si es otro, toca de nuevo\./

describe('GET /business/orders/attempts/{key}: qué hizo una clave (CAX-D-006)', () => {
  async function consultar(key: string, token: string | null = tokens.a) {
    const res = await consultarIntento(
      new Request(`${LOCAL_URL}/api/v1/business/orders/attempts/${key}`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }),
      { params: Promise.resolve({ key }) },
    )
    return { status: res.status, cache: res.headers.get('cache-control'), json: await res.json() }
  }

  it('creó un pedido: cuál es y cómo está ahora, sin caché', async () => {
    const key = clave()
    const creado = await enviar(pedido(), key)
    const antes = await consultar(key)
    expect(antes.status).toBe(200)
    expect(antes.cache).toBe('private, no-store')
    const orden = { id: creado.data?.id, shortId: creado.data?.shortId }
    const { state, order } = ManualOrderAttemptSchema.parse(antes.json.data)
    expect({ state, order }).toEqual({
      state: 'created',
      order: { ...orden, status: expect.not.stringMatching(/^cancelled$/) },
    })

    await db
      .from('orders')
      .update({ status: 'cancelled' })
      .eq('id', creado.data?.id as string)
    expect((await consultar(key)).json.data).toEqual({
      state: 'created',
      order: { ...orden, status: 'cancelled' },
    })
  })

  it('una clave sin usar, una rechazada y la de otro negocio: no consta', async () => {
    const nada = { state: 'not_found', order: null }
    expect((await consultar(crypto.randomUUID())).json.data).toEqual(nada)

    const rechazada = clave()
    expect((await enviar(pedido({ totalAmount: 0.5 }), rechazada)).status).not.toBe(201)
    expect((await consultar(rechazada)).json.data).toEqual(nada)

    const ajena = clave()
    expect((await enviar(pedido(), ajena)).status).toBe(201)
    expect((await consultar(ajena, tokens.b)).json.data).toEqual(nada)
  })

  it('solo recibió el aviso de un posible repetido: lo dice, y no nombra ese pedido como suyo', async () => {
    const body = pedido()
    await crearConApiVieja(body)
    const key = clave()
    expect((await enviar(body, key)).previousShortId).toBeTruthy()
    expect((await consultar(key)).json.data).toEqual({ state: 'notice', order: null })
  })

  it('sin sesión, 401; con una clave que no es UUID, 422', async () => {
    expect((await consultar(crypto.randomUUID(), null)).status).toBe(401)
    expect((await consultar('no-es-uuid')).status).toBe(422)
  })
})

describe('un pedido de la API anterior, sin clave (CAX-B-006)', () => {
  it('se perdió la respuesta: el reintento avisa y no crea; el siguiente toque sí crea', async () => {
    const body = conNombre('Vecina Sin Clave')
    const viejo = await crearConApiVieja(body)
    const key = clave()

    const reintento = await enviar(body, key)
    expect(await pedidosDe(body.customerPhone), 'se duplicó').toEqual([viejo.id])
    expect(reintento.status).toBe(409)
    expect(reintento.code).toBe('conflict')
    expect(reintento.detail).toMatch(AVISO)
    expect(reintento.detail).toContain(viejo.shortId)
    expect(reintento.previousShortId).toBe(viejo.shortId)
    // El panel de 66658c34 reenvía solo si lee esa palabra (CAX-B-004).
    expect(JSON.stringify(reintento).toLowerCase()).not.toContain('idempotency')

    // La misma clave otra vez (otro corte): tampoco crea.
    const otraVez = await enviar(body, key)
    expect(otraVez).toMatchObject({ status: 409, code: 'conflict', previousShortId: viejo.shortId })
    expect(otraVez.detail).toMatch(AVISO)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)

    // Era de verdad otro pedido: clave nueva y se crea. Un tercero igual es otro envío, con su propio aviso.
    expect((await enviar(body, clave())).status).toBe(201)
    expect((await enviar(body, clave())).status).toBe(409)
    expect((await enviar(body, clave())).status).toBe(201)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(3)
  })

  it('el 409 de una clave ya usada no lleva `previousShortId`', async () => {
    const body = conNombre('Vecina Clave Usada')
    const key = clave()
    expect((await enviar(body, key)).status).toBe(201)
    const otroCuerpo = await enviar({ ...body, totalAmount: 45 }, key)
    expect([otroCuerpo.status, otroCuerpo.code]).toEqual([409, 'conflict'])
    expect(otroCuerpo).not.toHaveProperty('previousShortId')

    // Tampoco si el pedido que creó ya está cancelado, ni si la clave avisó y ahora trae otro cuerpo.
    const { error } = await db
      .from('orders')
      .update({ status: 'cancelled' })
      .eq('customer_phone', body.customerPhone)
    expect(error, error?.message).toBeNull()
    const cancelado = await enviar(body, key)
    expect(cancelado.status).toBe(409)
    expect(cancelado).not.toHaveProperty('previousShortId')

    const repetido = conNombre('Vecina Clave Que Avisó')
    await crearConApiVieja(repetido)
    const avisada = clave()
    expect(await enviar(repetido, avisada)).toHaveProperty('previousShortId')
    const cambiado = await enviar({ ...repetido, totalAmount: 45 }, avisada)
    expect(cambiado.status).toBe(409)
    expect(cambiado).not.toHaveProperty('previousShortId')
  })

  it.each([
    ['el total', { totalAmount: 45 }],
    ['la referencia', { deliveryReference: 'Casa azul de la esquina, segundo piso' }],
    ['el nombre', { customerName: 'Vecina Corregida' }],
  ])('la cajera corrigió %s antes de reintentar: también avisa', async (_que, cambio) => {
    const body = conNombre('Vecina Que Corrige')
    await crearConApiVieja(body)
    const res = await enviar({ ...body, ...cambio }, clave())
    expect(res.status).toBe(409)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)
  })

  it('corrigió el celular: lo reconoce por el nombre', async () => {
    const body = conNombre('Vecina Otro Celular')
    await crearConApiVieja(body)
    const corregido = { ...body, customerName: ' vecina otro CELULAR ', customerPhone: nextTel() }
    telefonos.push(corregido.customerPhone)
    expect((await enviar(corregido, clave())).status).toBe(409)
    expect(await pedidosDe(corregido.customerPhone)).toHaveLength(0)
  })

  it('con dos pedidos así del mismo cliente avisa una sola vez', async () => {
    const body = conNombre('Vecina Repetida')
    await crearConApiVieja(body)
    await crearConApiVieja(body)
    expect((await enviar(body, clave())).status).toBe(409)
    expect((await enviar(body, clave())).status).toBe(201)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(3)
  })

  it('un negocio que llama «Cliente» a todos: otra venta con otro celular y otro monto se crea sin avisos', async () => {
    for (let i = 0; i < 6; i++) {
      await crearConApiVieja(conNombre('Cliente', { totalAmount: 20 + i }))
    }
    const venta = conNombre('Cliente', { totalAmount: 48 })
    const res = await enviar(venta, clave())
    expect(res.status, res.detail).toBe(201)

    // Con el monto de una de ellas sí puede ser su reintento con el celular corregido: avisa de esa y de ninguna más.
    const parecida = await enviar(conNombre('Cliente', { totalAmount: 23 }), clave())
    expect(parecida.status).toBe(409)
    expect(parecida.detail?.match(/#\w{8}/g)).toHaveLength(1)
  })

  it('otra venta con el mismo nombre no gasta el aviso del reintento de verdad', async () => {
    const perdido = conNombre('Cliente')
    await crearConApiVieja(perdido)
    const otraVenta = conNombre('Cliente')
    expect(otraVenta.customerPhone).not.toBe(perdido.customerPhone)
    expect((await enviar(otraVenta, clave())).status).toBe(409)
    expect((await enviar(otraVenta, clave())).status).toBe(201)

    expect((await enviar(perdido, clave())).status, 'se duplicó sin avisar').toBe(409)
    expect(await pedidosDe(perdido.customerPhone)).toHaveLength(1)
    // Y si de verdad era otro, el segundo toque lo crea.
    expect((await enviar(perdido, clave())).status).toBe(201)
  })

  it('corrige algo entre los dos toques: avisa otra vez, y el siguiente con eso mismo crea', async () => {
    const body = conNombre('Vecina Entre Toques')
    await crearConApiVieja(body)
    expect((await enviar(body, clave())).status).toBe(409)
    const corregido = { ...body, totalAmount: 41 }
    expect((await enviar(corregido, clave())).status).toBe(409)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)
    expect((await enviar(corregido, clave())).status).toBe(201)
  })

  it('dos cajeras a la vez, con ventas distintas del mismo nombre: cada una recibe su aviso', async () => {
    const perdido = conNombre('Cliente De Dos Cajas')
    await crearConApiVieja(perdido)
    const otra = conNombre('Cliente De Dos Cajas')
    const res = await Promise.all([enviar(perdido, clave()), enviar(otra, clave())])
    expect(res.map((r) => r.status)).toEqual([409, 409])
    expect(await pedidosDe(perdido.customerPhone)).toHaveLength(1)
    expect(await pedidosDe(otra.customerPhone)).toHaveLength(0)
  })

  it('un pedido anterior ya cancelado no avisa', async () => {
    const body = conNombre('Vecina Que Canceló')
    const viejo = await crearConApiVieja(body)
    const { error } = await db.from('orders').update({ status: 'cancelled' }).eq('id', viejo.id)
    expect(error, error?.message).toBeNull()
    expect((await enviar(body, clave())).status).toBe(201)
  })

  it('la API vieja todavía no confirmó: la nueva la espera y no duplica', async () => {
    const body = conNombre('Vecina En Curso')
    const a = argsApiVieja(body)
    const { terminado } = await sesionRetenida(
      `api-vieja-${body.customerPhone}`,
      `SELECT public.create_business_manual_order(
         p_business_user_id => '${a.p_business_user_id}', p_delivery_method => '${a.p_delivery_method}',
         p_payment_intent => '${a.p_payment_intent}', p_customer_name => '${a.p_customer_name}',
         p_customer_phone => '${a.p_customer_phone}', p_total_amount => ${a.p_total_amount},
         p_prep_time_minutes => 20, p_delivery_reference => '${a.p_delivery_reference}',
         p_delivery_distance_band => 'near') IS NOT NULL;`,
    )
    const res = await enviar(body, clave())
    await terminado
    expect(await pedidosDe(body.customerPhone), 'se duplicó').toHaveLength(1)
    expect(res.status, JSON.stringify(res)).toBe(409)
  })

  it('no estorba: otro cliente, otro negocio, uno de hace más de 24 h o dos iguales con clave', async () => {
    const body = conNombre('Vecina Con Pedido Viejo')
    const viejo = await crearConApiVieja(body)
    expect((await enviar(conNombre('Otra Persona'), clave())).status).toBe(201)
    expect((await enviar(body, clave(), tokens.b)).status).toBe(201)

    const { error } = await db
      .from('orders')
      .update({ created_at: new Date(Date.now() - 25 * 3_600_000).toISOString() })
      .eq('id', viejo.id)
    expect(error, error?.message).toBeNull()
    expect((await enviar(body, clave())).status).toBe(201)
    expect((await enviar(body, clave())).status).toBe(201)
  })
})

describe('el aviso es del envío que lo recibió (CAX-A-006)', () => {
  type Pedido = ReturnType<typeof pedido>
  type Aviso = { key: string; shortId: string } | null
  /** El panel actual: siempre dice qué aviso vio, o `null` si ninguno. */
  const actual = (body: Pedido, key: string, previousNotice: Aviso = null, token = tokens.a) =>
    enviar({ ...body, previousNotice }, key, token)
  /** Envía, exige el aviso y devuelve lo que ese panel mandará en el siguiente toque. */
  async function avisado(body: Pedido, token = tokens.a) {
    const key = clave()
    const res = await actual(body, key, null, token)
    expect([res.status, res.code], JSON.stringify(res)).toEqual([409, 'conflict'])
    return { key, shortId: res.previousShortId as string }
  }

  it.each([
    ['otra caja', 'a2'],
    ['otra pestaña de la misma caja', 'a'],
  ] as const)('%s, con los mismos datos y otra clave, recibe su propio aviso y no crea por el ajeno', async (_c, sesion) => {
    const body = conNombre('Vecina De Dos Cajas')
    const viejo = await crearConApiVieja(body)
    const una = await avisado(body)
    const otra = await avisado(body, tokens[sesion])
    expect(await pedidosDe(body.customerPhone), 'se duplicó por un aviso ajeno').toEqual([viejo.id])
    expect(otra.shortId).toBe(viejo.shortId)

    // Cada una puede crear, pero solo confirmando el suyo.
    expect((await actual(body, clave(), una)).status).toBe(201)
    expect((await actual(body, clave(), otra, tokens[sesion])).status).toBe(201)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(3)
  })

  it('se pierde la respuesta del aviso: la otra caja avisa igual, y el reintento de la primera lo repite', async () => {
    const body = conNombre('Vecina Aviso Perdido')
    const viejo = await crearConApiVieja(body)
    const key = clave()
    await actual(body, key)
    await avisado(body, tokens.a2)
    expect(await actual(body, key)).toMatchObject({ status: 409, previousShortId: viejo.shortId })
    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)
  })

  it('un aviso confirma un solo envío, también con dos a la vez, y el reintento de ese envío no crea otro', async () => {
    const body = conNombre('Vecina Confirma Una Vez')
    await crearConApiVieja(body)
    const aviso = await avisado(body)
    const llaves = [clave(), clave()]
    const res = await Promise.all(llaves.map((k) => actual(body, k, aviso)))
    expect(res.map((r) => r.status).sort()).toEqual([201, 409])
    const creado = res.findIndex((r) => r.status === 201)
    const replay = await actual(body, llaves[creado] as string, aviso)
    expect(replay.data).toEqual({ ...res[creado]?.data, replayed: true })
    expect(await pedidosDe(body.customerPhone)).toHaveLength(2)
  })

  it('una confirmación que no es de ese aviso no crea', async () => {
    const body = conNombre('Vecina Confirma Mal')
    await crearConApiVieja(body)
    const aviso = await avisado(body)
    for (const [caso, cuerpo, previa] of [
      ['otro pedido', body, { ...aviso, shortId: 'ZZZZ9999' }],
      ['una clave que no avisó', body, { ...aviso, key: clave() }],
      ['otros datos', { ...body, totalAmount: 41 }, aviso],
    ] as const) {
      expect((await actual(cuerpo, clave(), previa)).status, caso).toBe(409)
    }
    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)
    // El aviso sigue valiendo para quien lo recibió.
    expect((await actual(body, clave(), aviso)).status).toBe(201)
  })

  it('aparece otro pedido sin clave después del aviso: se avisa también de ese', async () => {
    const body = conNombre('Vecina Aparece Otro')
    await crearConApiVieja(body)
    const aviso = await avisado(body)
    const segundo = await crearConApiVieja(body)
    const res = await actual(body, clave(), aviso)
    expect(res).toMatchObject({ status: 409, previousShortId: segundo.shortId })
  })

  it('otro pedido posterior del mismo cliente no tapa el pedido perdido: el aviso nombra los dos, el más parecido primero', async () => {
    const perdido = conNombre('Cliente Tapado', { totalAmount: 30 })
    const viejo = await crearConApiVieja(perdido)
    const despues = await crearConApiVieja({ ...perdido, totalAmount: 55.5 })

    const key = clave()
    const res = await actual(perdido, key)
    expect(res.status).toBe(409)
    expect(res.detail, 'el pedido perdido no sale en el aviso').toContain(
      `#${viejo.shortId} (S/ 30)`,
    )
    expect(res.detail).toContain(`#${viejo.shortId} (S/ 30), #${despues.shortId} (S/ 55.50)`)
    expect(res.previousShortId).toBe(viejo.shortId)
    // El aviso repetido dice lo mismo.
    expect((await actual(perdido, key)).detail).toBe(res.detail)
    expect((await actual(perdido, clave(), { key, shortId: viejo.shortId })).status).toBe(201)
  })

  it.each([
    ['actual', true],
    ['anterior', false],
  ])('con más de cinco parecidos, el panel %s confirma solo los que se nombraron y recibe otro aviso con el resto', async (_p, confirma) => {
    const body = conNombre('Cliente De Siempre', { totalAmount: 30 })
    // El perdido es el más antiguo: solo el celular lo distingue de los demás.
    const perdido = await crearConApiVieja(body)
    const demas: string[] = []
    for (let i = 0; i < 6; i++) {
      const otro = conNombre('Cliente De Siempre', { totalAmount: 30 })
      demas.unshift((await crearConApiVieja(otro)).shortId)
    }
    const enviarlo = (key: string, aviso: Aviso) =>
      confirma ? actual(body, key, aviso) : enviar(body, key)
    const codigos = (detail = '') => [...detail.matchAll(/#(\w{8})/g)].map((m) => m[1])

    const k1 = clave()
    const uno = await enviarlo(k1, null)
    expect(codigos(uno.detail)).toEqual([perdido.shortId, ...demas.slice(0, 4)])
    const k2 = clave()
    const dos = await enviarlo(k2, { key: k1, shortId: uno.previousShortId as string })
    expect(dos.status, 'creó con pedidos sin nombrar').toBe(409)
    expect(codigos(dos.detail)).toEqual(demas.slice(4))
    const tres = await enviarlo(clave(), { key: k2, shortId: dos.previousShortId as string })
    expect(tres.status, tres.detail).toBe(201)
  })

  it('un rechazo no gasta la confirmación', async () => {
    const body = conNombre('Vecina Rechazada')
    await crearConApiVieja(body)
    const barato = { ...body, totalAmount: 1 }
    const aviso = await avisado(barato)
    expect((await actual(barato, clave(), aviso)).status).toBe(403)
    // Otra vez el mismo rechazo, no un aviso nuevo.
    expect((await actual(barato, clave(), aviso)).status).toBe(403)
  })

  it('el panel anterior, en dos cajas: cada sesión recibe su aviso y su segundo toque sí crea', async () => {
    const body = conNombre('Vecina Panel Anterior')
    await crearConApiVieja(body)
    expect((await enviar(body, clave())).status).toBe(409)
    expect((await enviar(body, clave(), tokens.a2)).status, 'creó por el aviso ajeno').toBe(409)
    expect(await pedidosDe(body.customerPhone)).toHaveLength(1)
    expect((await enviar(body, clave(), tokens.a2)).status).toBe(201)
    expect((await enviar(body, clave())).status).toBe(201)
  })

  it('el panel anterior no crea por un aviso que recibió el actual en la misma sesión', async () => {
    const body = conNombre('Vecina Paneles Mezclados')
    await crearConApiVieja(body)
    await avisado(body)
    expect((await enviar(body, clave())).status).toBe(409)
    expect((await enviar(body, clave())).status).toBe(201)
  })

  it('el panel anterior, con un aviso de hace más de 10 minutos: avisa otra vez y después crea', async () => {
    const body = conNombre('Vecina Aviso Viejo')
    await crearConApiVieja(body)
    const key = clave()
    expect((await enviar(body, key)).status).toBe(409)
    const { error } = await db
      .from('creation_idempotency')
      .update({ created_at: new Date(Date.now() - 11 * 60_000).toISOString() })
      .eq('key', key)
    expect(error, error?.message).toBeNull()
    expect((await enviar(body, clave())).status).toBe(409)
    expect((await enviar(body, clave())).status).toBe(201)
  })

  it.each([
    ['sin clave', { shortId: 'ABCD2345' }],
    ['con una clave que no es UUID', { key: 'x', shortId: 'ABCD2345' }],
  ])('una confirmación %s responde 422', async (_caso, previousNotice) => {
    const res = await enviar({ ...pedido(), previousNotice }, clave())
    expect(res.status).toBe(422)
  })
})

describe('create_manual_order_idempotently', () => {
  it('no la puede ejecutar una sesión de usuario', async () => {
    const conSesion = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
      global: { headers: { authorization: `Bearer ${tokens.a}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { error } = await conSesion.rpc('create_manual_order_idempotently', {
      p_business_user_id: FIXTURES.BUSINESS_USER_ID,
      p_key: crypto.randomUUID(),
      p_request_hash: 'x',
      p_args: {},
    })
    expect(error?.code).toBe('42501')
  })
})
