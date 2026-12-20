/**
 * PB-1 (opción a, Jesús 2026-12-19): una cuenta con un pedido cancelado porque su comprobante se rechazó por
 * segunda vez (`proof_rejected_final`) no crea otro pedido, en ningún negocio ni con ningún método, mientras:
 *   (i)   no pasen `payment_block_window_hours` (24) desde la cancelación y no haya apelado;
 *   (ii)  su apelación esté `pending` o `in_review`;
 *   (iii) su apelación esté aprobada con la devolución `pending`.
 * Es la regla de `apps/customer/lib/payment-block.ts` llevada a `create_customer_order` (0304). El rechazo es
 * `P0001` con mensaje `payment_block` y el `short_id` del pedido que bloquea en `detail`.
 *
 * Se prueba la RPC: la route lo traduce a 409 (`mv4b-customer-routes`, bloque PB-1).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { E2E as FIXTURES } from '../../scripts/e2e-fixtures'
import { localClient as db } from './helpers/local-db'

const NOMBRE = 'Vecino PB1'
const PIN = { lat: -9.151, lng: -78.28 }
const HORA = 60 * 60 * 1000

interface Cliente {
  id: string
  tel9: string
}

const clientes: Cliente[] = []

async function crearCliente(): Promise<Cliente> {
  const tel9 = `9${Math.floor(10_000_000 + Math.random() * 89_999_999)}`
  const { data, error } = await db.auth.admin.createUser({
    email: `pb1-${tel9}@integration.local`,
    password: 'test-password-12345',
    email_confirm: true,
    user_metadata: { full_name: NOMBRE },
  })
  if (error) throw new Error(error.message)
  const c = { id: data.user.id, tel9 }
  clientes.push(c)
  const { error: perr } = await db.from('customer_profiles').insert({
    user_id: c.id,
    full_name: NOMBRE,
    phone: `+51${tel9}`,
    phone_verified_at: new Date().toISOString(),
  })
  if (perr) throw new Error(perr.message)
  return c
}

function pedir(c: Cliente, paymentIntent: 'prepaid' | 'pending_cash' = 'prepaid') {
  return db.rpc('create_customer_order', {
    p_customer_user_id: c.id,
    p_business_id: FIXTURES.BUSINESS_ID,
    p_delivery_method: 'delivery',
    p_payment_intent: paymentIntent,
    p_customer_name: NOMBRE,
    p_customer_phone: c.tel9,
    p_delivery_address: 'Jr. Prueba PB1',
    p_delivery_reference: 'Portón verde, prueba PB1',
    p_delivery_lat: PIN.lat,
    p_delivery_lng: PIN.lng,
    p_items: [{ menu_item_id: FIXTURES.ITEM_POLLO_ID, quantity: 1, modifiers: [] }],
    p_source: 'customer_pwa',
    ...(paymentIntent === 'pending_cash' ? { p_client_pays_with: 100 } : {}),
  })
}

/** Un pedido real del cliente, cancelado por el 2.º rechazo hace `horas` horas. */
async function canceladoPorRechazo(
  c: Cliente,
  horas: number,
): Promise<{ id: string; shortId: string }> {
  const { data, error } = await pedir(c)
  if (error) throw new Error(`create_customer_order: ${error.message}`)
  const creado = data as { id: string; shortId: string }
  const { error: uerr } = await db
    .from('orders')
    .update({
      status: 'cancelled',
      cancel_reason: 'proof_rejected_final',
      cancelled_at: new Date(Date.now() - horas * HORA).toISOString(),
    })
    .eq('id', creado.id)
  if (uerr) throw new Error(uerr.message)
  return { id: creado.id, shortId: creado.shortId }
}

async function apelar(
  c: Cliente,
  orderId: string,
  appealStatus: string,
  refundStatus: string | null = null,
): Promise<void> {
  const { error } = await db.from('reports').insert({
    order_id: orderId,
    customer_user_id: c.id,
    business_id: FIXTURES.BUSINESS_ID,
    type: 'rejected_proof_disputed',
    description: 'Prueba PB1',
    appeal_status: appealStatus,
    refund_status: refundStatus,
    // `reports_refund_completed_integrity_check` (0067): una devolución completada lleva importe, captura y fecha.
    ...(refundStatus === 'completed'
      ? {
          refund_amount: 47,
          refund_proof_path: 'refunds/prueba-pb1.jpg',
          refund_completed_at: new Date().toISOString(),
        }
      : {}),
  })
  if (error) throw new Error(`apelación: ${error.message}`)
}

async function esperarBloqueo(
  c: Cliente,
  shortId: string,
  paymentIntent?: 'prepaid' | 'pending_cash',
) {
  const { data, error } = await pedir(c, paymentIntent)
  expect(data, 'no debió crear el pedido').toBeNull()
  expect(error?.code).toBe('P0001')
  expect(error?.message).toBe('payment_block')
  expect(error?.hint).toBe('payment_block')
  expect(error?.details).toBe(`payment_block:${shortId}`)
}

async function esperarLibre(c: Cliente) {
  const { data, error } = await pedir(c)
  expect(error, `debió crear el pedido: ${error?.message} ${error?.details}`).toBeNull()
  expect((data as { id: string }).id).toEqual(expect.any(String))
}

describe('PB-1 · un pedido cancelado por el 2.º rechazo del comprobante bloquea pedir otro', () => {
  beforeAll(async () => {
    const { count } = await db
      .from('businesses')
      .select('id', { count: 'exact', head: true })
      .eq('id', FIXTURES.BUSINESS_ID)
    if (!count) throw new Error('Falta el mundo e2e: corre `pnpm db:seed:e2e`')
  })

  afterAll(async () => {
    for (const c of clientes.splice(0)) {
      const { data: pedidos } = await db.from('orders').select('id').eq('customer_user_id', c.id)
      const ids = (pedidos ?? []).map((p) => p.id)
      if (ids.length > 0) {
        await db.from('reports').delete().in('order_id', ids)
        await db.from('business_charges').delete().in('order_id', ids)
        await db.from('domain_events').delete().in('aggregate_id', ids)
        await db.from('order_event_log').delete().in('order_id', ids)
        await db.from('customer_order_items').delete().in('order_id', ids)
        await db.from('orders').delete().in('id', ids)
      }
      await db.from('customer_profiles').delete().eq('user_id', c.id)
      await db.from('users').delete().eq('id', c.id)
      await db.auth.admin.deleteUser(c.id)
    }
  })

  it('la ventana vive en app_settings y arranca en 24 horas', async () => {
    const { data } = await db
      .from('app_settings')
      .select('value')
      .eq('key', 'payment_block_window_hours')
      .single()
    expect(data?.value).toBe(24)
  })

  it('(i) dentro de las 24 h y sin apelación: bloquea, también con efectivo', async () => {
    const c = await crearCliente()
    const { shortId } = await canceladoPorRechazo(c, 1)
    await esperarBloqueo(c, shortId)
    await esperarBloqueo(c, shortId, 'pending_cash')
  })

  it('(ii) apelación pending o in_review: bloquea aunque ya pasaron las 24 h', async () => {
    for (const estado of ['pending', 'in_review']) {
      const c = await crearCliente()
      const { id, shortId } = await canceladoPorRechazo(c, 30)
      await apelar(c, id, estado)
      await esperarBloqueo(c, shortId)
    }
  })

  it('(iii) apelación aprobada con la devolución pending: bloquea', async () => {
    const c = await crearCliente()
    const { id, shortId } = await canceladoPorRechazo(c, 30)
    await apelar(c, id, 'approved', 'pending')
    await esperarBloqueo(c, shortId)
  })

  it('no bloquea: pasaron las 24 h sin apelación', async () => {
    const c = await crearCliente()
    await canceladoPorRechazo(c, 25)
    await esperarLibre(c)
  })

  it('no bloquea: apelación rechazada (aun dentro de las 24 h)', async () => {
    const c = await crearCliente()
    const { id } = await canceladoPorRechazo(c, 1)
    await apelar(c, id, 'rejected')
    await esperarLibre(c)
  })

  it('no bloquea: apelación aprobada con la devolución completada', async () => {
    const c = await crearCliente()
    const { id } = await canceladoPorRechazo(c, 1)
    await apelar(c, id, 'approved', 'completed')
    await esperarLibre(c)
  })

  it('no bloquea: otra cancelación (no por el rechazo del comprobante) dentro de las 24 h', async () => {
    const c = await crearCliente()
    const { data, error } = await pedir(c)
    if (error) throw new Error(error.message)
    await db
      .from('orders')
      .update({
        status: 'cancelled',
        cancel_reason: 'customer_cancelled',
        cancelled_at: new Date().toISOString(),
      })
      .eq('id', (data as { id: string }).id)
    await esperarLibre(c)
  })

  it('la ventana se lee de app_settings: con 0.5 h, una cancelación de hace 1 h ya no bloquea', async () => {
    const { data: previo } = await db
      .from('app_settings')
      .select('value')
      .eq('key', 'payment_block_window_hours')
      .single()
    await db.from('app_settings').update({ value: 0.5 }).eq('key', 'payment_block_window_hours')
    try {
      const c = await crearCliente()
      await canceladoPorRechazo(c, 1)
      await esperarLibre(c)
    } finally {
      await db
        .from('app_settings')
        .update({ value: (previo?.value ?? 24) as never })
        .eq('key', 'payment_block_window_hours')
    }
  })
})
