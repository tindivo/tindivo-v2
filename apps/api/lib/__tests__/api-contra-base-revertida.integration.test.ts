/**
 * La API de esta entrega sirve contra la base REVERTIDA (CAX-A2-005, Codex, versión final), por la capa HTTP real:
 * los mismos handlers, con JWT de usuarios, contra la base local revertida de verdad con el archivo que arma
 * `scripts/version-final-recuperacion.mjs`.
 *
 * QUÉ AMARRA
 *  · Lo que usa el Android publicado (cotizar, crear, prepay-info, subir la captura, cancelar, seguimiento e historial)
 *    responde igual y con todos los campos de su contrato: por eso la API no se baja al revertir.
 *  · El pedido manual de la cajera se crea y su reintento no se duplica: la 0311 no se revierte.
 *  · El pago único, que la base revertida no conoce, responde 409 y nunca 500.
 *  · Con la confirmación apagada o la base revertida, `prepay-info` no invita a pagar por adelantado un pago único: nadie
 *    podría confirmarlo y el motorizado lo cobraría otra vez. El prepago obligatorio sigue dando su número.
 *  · Al recuperar, una pestaña del panel que quedó abierta NO puede confirmar hasta el paso `encender` (CAX-A2-007).
 *
 * OJO: confirma los cambios en la base local. `afterAll` la deja como estaba y lo comprueba; si la corrida se corta a
 * la mitad, la siguiente se niega a empezar y pide `pnpm db:cycle`.
 */
import { createClient } from '@supabase/supabase-js'
import {
  CheckoutQuoteSchema,
  CustomerOrderDetailSchema,
  CustomerOrderListSchema,
  PrepayInfoSchema,
  PrepayProofAcceptedSchema,
  PrepayProofUploadUrlSchema,
} from '@tindivo/contracts/openapi'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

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
  sendOrderPrepayProofUploaded: vi.fn(async () => ({})),
  sendOrderValidation: vi.fn(async () => ({})),
}))

import { armar } from '../../../../scripts/version-final-recuperacion.mjs'
import { POST as confirmPayment } from '../../app/api/v1/business/orders/[id]/payment-confirmation/route'
import { POST as rejectProof } from '../../app/api/v1/business/orders/[id]/payment-proof/reject/route'
import { POST as postManual } from '../../app/api/v1/business/orders/route'
import { POST as postQuote } from '../../app/api/v1/customer/checkout/quote/route'
import { POST as cancelOrder } from '../../app/api/v1/customer/orders/[id]/cancel/route'
import { GET as getPrepayInfo } from '../../app/api/v1/customer/orders/[id]/prepay-info/route'
import { POST as confirmProof } from '../../app/api/v1/customer/orders/[id]/prepay-proof/route'
import { POST as createUploadUrl } from '../../app/api/v1/customer/orders/[id]/prepay-proof/upload-url/route'
import { GET as getOrder } from '../../app/api/v1/customer/orders/[id]/route'
import { GET as getOrders, POST as postOrder } from '../../app/api/v1/customer/orders/route'
import { E2E as FIXTURES } from '../../scripts/e2e-fixtures'
import {
  cleanup,
  localClient as db,
  E2E,
  removeProofObjects,
  type SeededOrder,
  seedPrepaidOrder,
  setOrderStatus,
} from './helpers/local-db'
import { psql } from './helpers/psql-session'

/** Nombre que barre `vitest.global-setup.ts` si la corrida muere. */
const NOMBRE = 'Vecino MV4b'
const CLAVE = 'test-password-12345'
/** Prefijo que barre `PREFIJO_TELEFONO_EDICION` del globalSetup. */
const TEL_MANUAL = '987654796'

type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>
interface Respuesta {
  status: number
  body: { data?: unknown; code?: string; detail?: string } | null
}

const sembrados: SeededOrder[] = []
let cliente = { id: '', token: '', tel9: '' }
let tokenNegocio = ''
let antes: string[] = []

/** Funciones, permisos y configuración: lo que la reversión y la recuperación mueven. */
async function foto(): Promise<string[]> {
  const r = await psql(`
    select 'FN|' || p.oid::regprocedure || '|' || md5(pg_get_functiondef(p.oid)) || '|' || coalesce(p.proacl::text, '-')
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') order by 1;
    select 'REL|' || c.oid::regclass || '|' || coalesce((select string_agg(a::text, ',' order by a::text)
             from unnest(c.relacl) a), '-')
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'p') order by 1;
    select 'CFG|' || key || '|' || value::text from public.app_settings order by 1;`)
  expect(r.code, r.stderr).toBe(0)
  return r.lineas
}

/**
 * Qué le falta a la base para ser la de la 0311 encendida; `null` si nada. Una corrida cortada la deja a medias, y
 * tomarla por buena daría una prueba verde sobre una base revertida, o una restauración a ese mismo estado.
 */
async function loQueFalta(): Promise<string | null> {
  const r = await psql(`
    select case
      when to_regprocedure('public.confirm_delivery_payment(uuid,uuid)') is null then 'está revertida'
      when not exists (select 1 from pg_proc where position('proof_in_review' in prosrc) > 0
             and oid = to_regprocedure('public.delivery_payment_proof_next_attempt(uuid,uuid)'))
        or to_regprocedure('public.create_manual_order_idempotently(uuid,uuid,text,jsonb)') is null
        then 'no tiene todas las migraciones de la 0302 a la 0311'
      when not has_function_privilege('service_role', to_regprocedure('public.confirm_delivery_payment(uuid,uuid)'), 'execute')
        then 'tiene apagada la confirmación del pago único'
      else 'entera' end;`)
  expect(r.code, r.stderr).toBe(0)
  const estado = r.lineas.at(-1)
  if (estado === 'entera') return null
  return `La base local ${estado}, seguramente por una corrida cortada a la mitad. Corre \`pnpm db:cycle\` y repite.`
}

/** Aplica un archivo como la CLI: entero, en una transacción. Después espera a que PostgREST vea la base nueva. */
async function aplicar(...modos: Parameters<typeof armar>[0][]) {
  for (const modo of modos) {
    const r = await psql(`BEGIN;\n${armar(modo)}\n;\nCOMMIT;\nNOTIFY pgrst, 'reload schema';`)
    expect(r.code, `${modo}: ${r.stderr}`).toBe(0)
  }
  const debeExistir = !modos.includes('revertir')
  await vi.waitFor(
    async () => {
      const { error } = await db.rpc('delivery_payment_proof_next_attempt', {
        p_order_id: crypto.randomUUID(),
        p_customer_user_id: crypto.randomUUID(),
      })
      expect(error?.code !== 'PGRST202').toBe(debeExistir)
    },
    { timeout: 10_000, interval: 200 },
  )
}

async function entrar(email: string, password: string): Promise<string> {
  const anon = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await anon.auth.signInWithPassword({ email, password })
  if (error || !data.session) throw new Error(`No se pudo entrar: ${error?.message}`)
  return data.session.access_token
}

async function llamar(
  handler: unknown,
  method: 'GET' | 'POST',
  bearer: string,
  opts: { id?: string; body?: unknown; key?: string } = {},
): Promise<Respuesta> {
  const res = await (handler as Handler)(
    new Request('http://localhost:3001/api/v1/x', {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bearer}`,
        ...(opts.key ? { 'idempotency-key': opts.key } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    { params: Promise.resolve({ id: opts.id ?? '' }) },
  )
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

const items = [
  { menuItemId: FIXTURES.ITEM_POLLO_ID, quantity: 1, modifiers: [FIXTURES.MODOPT_QUESO_ID] },
]
const PIN = { lat: -9.151, lng: -78.28 }

/** El prepago de punta a punta por las rutas que usa Android; cada respuesta, contra su contrato. */
async function recorridoDeAndroid() {
  const cotiza = await llamar(postQuote, 'POST', cliente.token, {
    body: {
      businessId: FIXTURES.BUSINESS_ID,
      deliveryMethod: 'delivery',
      coordinates: PIN,
      items,
    },
  })
  expect(cotiza.status, JSON.stringify(cotiza.body)).toBe(200)
  CheckoutQuoteSchema.parse(cotiza.body?.data)

  const crear = () =>
    llamar(postOrder, 'POST', cliente.token, {
      key: crypto.randomUUID(),
      body: {
        businessId: FIXTURES.BUSINESS_ID,
        deliveryMethod: 'delivery',
        paymentIntent: 'prepaid',
        customerName: NOMBRE,
        customerPhone: cliente.tel9,
        deliveryAddress: 'Jr. Prueba 1',
        deliveryReference: 'Casa de dos pisos, prueba MV4b',
        coordinates: PIN,
        items,
      },
    })
  const detalle = async (id: string) => {
    const r = await llamar(getOrder, 'GET', cliente.token, { id })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    return CustomerOrderDetailSchema.parse(r.body?.data)
  }

  const uno = await crear()
  expect(uno.status, JSON.stringify(uno.body)).toBe(201)
  const cancelado = (uno.body?.data as { id: string }).id
  // El plazo que la app enseña mientras espera (C1D-001).
  expect((await detalle(cancelado)).currentWait).toMatchObject({ kind: expect.any(String) })
  const cancela = await llamar(cancelOrder, 'POST', cliente.token, { id: cancelado })
  expect(cancela.status, JSON.stringify(cancela.body)).toBe(200)
  expect((await detalle(cancelado)).status).toBe('cancelled')

  const dos = await crear()
  expect(dos.status, JSON.stringify(dos.body)).toBe(201)
  const id = (dos.body?.data as { id: string }).id
  await setOrderStatus(id, 'awaiting_payment')
  expect((await detalle(id)).currentWait).toMatchObject({ kind: 'payment' })
  const info = await llamar(getPrepayInfo, 'GET', cliente.token, { id })
  expect(info.status, JSON.stringify(info.body)).toBe(200)
  const prepago = PrepayInfoSchema.parse(info.body?.data)
  // El prepago obligatorio no pasa por `confirm_delivery_payment`: siempre dice a quién pagar.
  expect(prepago.yapeNumber).toEqual(expect.any(String))
  expect(prepago).toMatchObject({
    currency: 'PEN',
    proofOptional: false,
    canUploadProof: true,
    paymentProofStatus: null,
    paymentVerifiedAt: null,
  })
  const url = await llamar(createUploadUrl, 'POST', cliente.token, {
    id,
    body: { contentType: 'image/png' },
  })
  expect(url.status, JSON.stringify(url.body)).toBe(200)
  const { path, uploadUrl } = PrepayProofUploadUrlSchema.parse(url.body?.data)
  const put = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': 'image/png' },
    body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  })
  expect(put.status).toBe(200)
  const captura = await llamar(confirmProof, 'POST', cliente.token, { id, body: { path } })
  expect(captura.status, JSON.stringify(captura.body)).toBe(200)
  PrepayProofAcceptedSchema.parse(captura.body?.data)
  expect(await detalle(id)).toMatchObject({ status: 'validando', proofAttempt: 1 })

  const historial = await llamar(getOrders, 'GET', cliente.token)
  expect(historial.status).toBe(200)
  expect(CustomerOrderListSchema.parse(historial.body?.data).items).toHaveLength(2)
}

/** Un pago único ya aceptado por el negocio e2e, del cliente de la prueba. */
async function pagoUnico(): Promise<string> {
  const seed = await seedPrepaidOrder({
    paymentIntent: 'pending_yape',
    status: 'pending_acceptance',
    source: 'customer_pwa',
  })
  sembrados.push(seed)
  const { error } = await db
    .from('orders')
    .update({ customer_user_id: cliente.id, business_id: E2E.BUSINESS_ID })
    .eq('id', seed.orderId)
  if (error) throw new Error(error.message)
  await setOrderStatus(seed.orderId, 'confirmed')
  await setOrderStatus(seed.orderId, 'preparing')
  return seed.orderId
}

/** `prepay-info` de un pedido, contra su contrato. */
async function infoDe(id: string) {
  const r = await llamar(getPrepayInfo, 'GET', cliente.token, { id })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return PrepayInfoSchema.parse(r.body?.data)
}
const SIN_CUENTA = { paymentQr: null, yapeNumber: null, qrUrl: null, canUploadProof: false }

/** Sin poder confirmarse, ni a quién pagar ni dónde subir; quien ya envió su captura la sigue viendo recibida. */
async function noInvitaAPagar() {
  const id = await pagoUnico()
  expect(await infoDe(id)).toMatchObject({ ...SIN_CUENTA, proofOptional: false })
  const { error } = await db
    .from('orders')
    .update({ payment_proof_status: 'pending', proof_attempt: 1 })
    .eq('id', id)
  expect(error, error?.message).toBeNull()
  expect(await infoDe(id)).toMatchObject({
    ...SIN_CUENTA,
    proofOptional: true,
    paymentProofStatus: 'pending',
  })
}

const verificado = async (id: string) =>
  (await db.from('orders').select('payment_verified_at').eq('id', id).single()).data
    ?.payment_verified_at

async function borrarPedidosDelCliente() {
  const { data } = await db.from('orders').select('id').eq('customer_user_id', cliente.id)
  for (const { id } of data ?? []) {
    if (sembrados.some((s) => s.orderId === id)) continue
    await removeProofObjects(cliente.id, id)
    await db.from('business_charges').delete().eq('order_id', id)
    await db.from('domain_events').delete().eq('aggregate_id', id)
    await db.from('order_event_log').delete().eq('order_id', id)
    await db.from('orders').delete().eq('id', id)
  }
  await db.from('creation_idempotency').delete().eq('user_id', cliente.id)
}

beforeAll(async () => {
  const falta = await loQueFalta()
  if (falta) throw new Error(falta)
  antes = await foto()
  const tel9 = `9${Math.floor(10_000_000 + Math.random() * 89_999_999)}`
  const email = `mv4b-${tel9}@integration.local`
  const { data, error } = await db.auth.admin.createUser({
    email,
    password: CLAVE,
    email_confirm: true,
    user_metadata: { full_name: NOMBRE },
  })
  if (error) throw new Error(error.message)
  const { error: perfil } = await db.from('customer_profiles').insert({
    user_id: data.user.id,
    full_name: NOMBRE,
    phone: `+51${tel9}`,
    phone_verified_at: new Date().toISOString(),
  })
  if (perfil) throw new Error(perfil.message)
  cliente = { id: data.user.id, token: await entrar(email, CLAVE), tel9 }
  tokenNegocio = await entrar(FIXTURES.BUSINESS_EMAIL, FIXTURES.PASSWORD)
}, 90_000)

afterEach(async () => {
  for (const s of sembrados.splice(0)) {
    await db.from('order_event_log').delete().eq('order_id', s.orderId)
    await removeProofObjects(cliente.id, s.orderId)
    await cleanup(s)
  }
  await borrarPedidosDelCliente()
  const { data } = await db.from('orders').select('id').eq('customer_phone', TEL_MANUAL)
  for (const { id } of data ?? []) {
    await db.from('creation_idempotency').delete().eq('resource_id', id)
    await db.from('domain_events').delete().eq('aggregate_id', id)
    await db.from('order_event_log').delete().eq('order_id', id)
    await db.from('orders').delete().eq('id', id)
  }
  await db.from('address_directory').delete().eq('phone', TEL_MANUAL)
})

afterAll(async () => {
  // No llegó a empezar: no hay estado al que volver.
  if (antes.length === 0) return
  try {
    if ((await foto()).join('\n') !== antes.join('\n')) await aplicar('recuperar', 'encender')
    expect(await foto(), 'la base local no quedó como estaba: corre `pnpm db:cycle`').toEqual(antes)
  } finally {
    if (cliente.id) {
      await db.from('customer_profiles').delete().eq('user_id', cliente.id)
      await db.from('users').delete().eq('id', cliente.id)
      await db.auth.admin.deleteUser(cliente.id)
    }
  }
}, 90_000)

describe('con la confirmación apagada (CAX-A2-005)', () => {
  beforeAll(async () => {
    const id = await pagoUnico()
    expect(await infoDe(id), 'encendida').toMatchObject({
      yapeNumber: expect.any(String),
      proofOptional: true,
      canUploadProof: true,
    })
    await aplicar('apagar')
  }, 60_000)

  it('el pago único no invita a pagar por adelantado', noInvitaAPagar)

  it('el prepago obligatorio sigue entero', async () => {
    await recorridoDeAndroid()
  }, 60_000)

  it('una corrida que empezara así se negaría', async () => {
    expect(await loQueFalta()).toMatch(/apagada la confirmación.*pnpm db:cycle/)
  })
})

describe('la API de esta entrega contra la base revertida', () => {
  beforeAll(async () => {
    await aplicar('revertir')
  }, 60_000)

  it('el pago único no invita a pagar por adelantado', noInvitaAPagar)

  it('una corrida que empezara así se negaría', async () => {
    expect(await loQueFalta()).toMatch(/está revertida.*pnpm db:cycle/)
  })

  it('Android cotiza, crea, cancela, paga un prepago, sube su captura y lo sigue', async () => {
    await recorridoDeAndroid()
  }, 60_000)

  it('la cajera crea su pedido manual y el reintento no lo duplica', async () => {
    const body = {
      deliveryMethod: 'delivery',
      paymentIntent: 'pending_cash',
      deliveryDistanceBand: 'near',
      customerName: 'Vecina Base Revertida',
      customerPhone: TEL_MANUAL,
      deliveryReference: 'Porton verde frente al parque',
      prepTimeMinutes: 20,
      totalAmount: 30,
    }
    const key = crypto.randomUUID()
    for (let i = 0; i < 2; i++) {
      const r = await llamar(postManual, 'POST', tokenNegocio, { key, body })
      expect(r.status, JSON.stringify(r.body)).toBe(201)
    }
    const { data } = await db.from('orders').select('id').eq('customer_phone', TEL_MANUAL)
    expect(data).toHaveLength(1)
  })

  it('el pago único responde 409 en vez de 500 y no cambia el pedido', async () => {
    const id = await pagoUnico()
    const subir = await llamar(createUploadUrl, 'POST', cliente.token, {
      id,
      body: { contentType: 'image/png' },
    })
    const registrar = await llamar(confirmProof, 'POST', cliente.token, {
      id,
      body: { path: `${cliente.id}/${id}/attempt-1-x.png` },
    })
    const confirmar = await llamar(confirmPayment, 'POST', tokenNegocio, { id })
    const rechazar = await llamar(rejectProof, 'POST', tokenNegocio, {
      id,
      body: { attempt: 1, reasonCode: 'invalid_proof' },
    })
    expect(
      [subir, registrar, confirmar, rechazar].map((r) => [r.status, r.body?.code]),
      JSON.stringify([subir, registrar, confirmar, rechazar].map((r) => r.body)),
    ).toEqual([
      [409, 'invalid_state_transition'],
      [409, 'invalid_state_transition'],
      [409, 'conflict'],
      [409, 'conflict'],
    ])
    expect(confirmar.body?.detail).toMatch(/no quedó confirmado.*llama al motorizado/)
    expect(await verificado(id)).toBeNull()
  })
})

describe('al recuperar, la pestaña del panel que quedó abierta no se adelanta (CAX-A2-007)', () => {
  it('con todo repuesto sigue sin poder confirmar; después de `encender`, sí', async () => {
    await aplicar('recuperar')
    const id = await pagoUnico()
    expect(await infoDe(id)).toMatchObject({ ...SIN_CUENTA, proofOptional: false })
    const adelantada = await llamar(confirmPayment, 'POST', tokenNegocio, { id })
    expect(await verificado(id), 'confirmó antes de que los motorizados renovaran').toBeNull()
    expect([adelantada.status, adelantada.body?.code]).toEqual([409, 'conflict'])
    expect(adelantada.body?.detail).toMatch(/Por ahora no se puede confirmar/)

    await aplicar('encender')
    expect(await infoDe(id)).toMatchObject({
      yapeNumber: expect.any(String),
      proofOptional: true,
      canUploadProof: true,
    })
    const ahora = await llamar(confirmPayment, 'POST', tokenNegocio, { id })
    expect(ahora.status, JSON.stringify(ahora.body)).toBe(200)
    expect(await verificado(id)).not.toBeNull()
  }, 60_000)

  it('y el recorrido de Android sigue igual con la base recuperada', async () => {
    await recorridoDeAndroid()
  }, 60_000)
})
