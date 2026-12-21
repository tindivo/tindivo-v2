/**
 * El saldo del negocio no se queda atrás cuando dos cargos entran a la vez (CAX-002, Codex lote A R1).
 *
 * QUÉ AMARRA
 *  · `recalc_business_balance` (0308) bloquea la fila del negocio ANTES de sumar: con dos cargos
 *    concurrentes del mismo negocio, el segundo espera al primero y suma lo ya confirmado. Antes, la
 *    suma salía de la instantánea de la sentencia y el segundo recálculo pisaba el saldo con una suma
 *    vieja: los dos cargos existían, pero `balance_due` omitía uno (A daba 5.00 en vez de 8.00).
 *  · Por el camino real: dos cancelaciones simultáneas de pagos únicos confirmados del mismo negocio
 *    dejan un `refund_charge` por pedido y `balance_due = SUM(pending)`.
 *  · Si el asiento de la devolución falla, el pedido se cancela igual, no queda cargo y sale un
 *    reporte `prepay_refund_review` (0306).
 *  · Reabrir un pedido cancelado y cancelarlo otra vez no duplica el `refund_charge` (guarda de
 *    idempotencia de la 0306).
 *  · Si el pedido ya tiene un `refund_charge` que no escribió el trigger (por ejemplo, uno de
 *    `resolve_fraud_claim`), no hay devolución automática ni silencio: sale un `prepay_refund_review`.
 */
import { execFileSync, spawn } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanupLedgerWorld,
  type LedgerWorld,
  randomShortId,
  seedLedgerWorld,
} from './helpers/ledger-fixtures'
import {
  cleanup,
  localClient as db,
  type SeededOrder,
  seedPrepaidOrder,
  setOrderStatus,
} from './helpers/local-db'
import { DB_CONTAINER, sesionRetenida } from './helpers/psql-session'

const CUSTOMER = 'e2e00000-0000-4000-8000-000000000003'
// seedPrepaidOrder: 50 de pedido + 3 de envío.
const TOTAL = 53

const mundos: LedgerWorld[] = []
const sembrados: SeededOrder[] = []
const extras: string[] = []

afterEach(async () => {
  for (const id of extras.splice(0)) {
    await db.from('business_charges').delete().eq('order_id', id)
    await db.from('reports').delete().eq('order_id', id)
    await db.from('domain_events').delete().eq('aggregate_id', id)
    await db.from('order_event_log').delete().eq('order_id', id)
    await db.from('orders').delete().eq('id', id)
  }
  while (sembrados.length) {
    const s = sembrados.pop()
    if (s) {
      await db.from('reports').delete().eq('order_id', s.orderId)
      await db.from('order_event_log').delete().eq('order_id', s.orderId)
      await db.from('business_charges').delete().eq('business_id', s.businessId)
      await cleanup(s)
    }
  }
  while (mundos.length) {
    const w = mundos.pop()
    if (w) await cleanupLedgerWorld(w)
  }
})

async function saldo(businessId: string) {
  const { data } = await db.from('businesses').select('balance_due').eq('id', businessId).single()
  const { data: pend } = await db
    .from('business_charges')
    .select('amount')
    .eq('business_id', businessId)
    .eq('status', 'pending')
  const suma = Math.round((pend ?? []).reduce((a, r) => a + Number(r.amount), 0) * 100) / 100
  return { balance: Number(data?.balance_due), suma }
}

/** Confirma el ingreso de un pago único ya aceptado. */
async function confirmar(orderId: string, ownerId: string) {
  await db.from('orders').update({ customer_user_id: CUSTOMER }).eq('id', orderId)
  await setOrderStatus(orderId, 'confirmed')
  const { error } = await db.rpc('confirm_delivery_payment', {
    p_order_id: orderId,
    p_actor_user_id: ownerId,
  })
  if (error) throw new Error(`no se pudo confirmar el pago: ${error.message}`)
}

/** Un pago único confirmado en un negocio propio. */
async function pagoUnicoConfirmado() {
  const seed = await seedPrepaidOrder({
    paymentIntent: 'pending_yape',
    status: 'pending_acceptance',
    source: 'customer_pwa',
  })
  sembrados.push(seed)
  await confirmar(seed.orderId, seed.userId)
  return seed
}

/** Otro pago único confirmado en el MISMO negocio de `seed`. */
async function otroDelMismoNegocio(seed: SeededOrder) {
  const { data, error } = await db
    .from('orders')
    .insert({
      business_id: seed.businessId,
      short_id: randomShortId(),
      customer_phone: '+51999000222',
      order_amount: 50.0,
      delivery_fee: 3.0,
      payment_intent: 'pending_yape',
      status: 'pending_acceptance',
      source: 'customer_pwa',
    })
    .select('id')
    .single()
  if (error) throw new Error(`seed orders failed: ${error.message}`)
  extras.push(data.id)
  await confirmar(data.id, seed.userId)
  return data.id
}

const CANCEL_PARAMS = { reason: 'business_cancelled', cancelReasonDetail: 'other' }

const cancelar = (orderId: string, ownerId: string) =>
  db.rpc('advance_order', {
    p_order_id: orderId,
    p_actor_user_id: ownerId,
    p_actor_role: 'business',
    p_action: 'cancel',
    p_params: CANCEL_PARAMS,
  })

async function refunds(orderId: string) {
  const { data } = await db
    .from('business_charges')
    .select('id,amount')
    .eq('order_id', orderId)
    .eq('charge_type', 'refund_charge')
  return data ?? []
}

async function reportesDeRevision(orderId: string) {
  const { data } = await db
    .from('reports')
    .select('id')
    .eq('order_id', orderId)
    .eq('type', 'prepay_refund_review')
  return data ?? []
}

describe('recálculo del saldo con cargos concurrentes del mismo negocio', () => {
  it('A. asiento directo: con la primera transacción retenida, el saldo final suma los dos cargos', async () => {
    const w = await seedLedgerWorld()
    mundos.push(w)

    const { terminado } = await sesionRetenida(
      `saldo-${w.businessId}`,
      `INSERT INTO public.business_charges (business_id, charge_type, amount, description)
       VALUES ('${w.businessId}', 'commission', 3.00, 'CAX-002 sesión 1');`,
    )
    const { error } = await db.from('business_charges').insert({
      business_id: w.businessId,
      charge_type: 'commission',
      amount: 5,
      description: 'CAX-002 sesión 2',
    })
    expect(error).toBeNull()
    await terminado

    const s = await saldo(w.businessId)
    expect(s.suma).toBe(8)
    expect(s.balance).toBe(8)
  })

  it('B. camino real: dos cancelaciones simultáneas dejan un refund_charge por pedido y el saldo cuadra', async () => {
    const seed = await pagoUnicoConfirmado()
    const o2 = await otroDelMismoNegocio(seed)

    const { terminado } = await sesionRetenida(
      `cancel-${seed.orderId}`,
      `SELECT public.advance_order('${seed.orderId}', '${seed.userId}', 'business', 'cancel', '${JSON.stringify(CANCEL_PARAMS)}');`,
    )
    const r = await cancelar(o2, seed.userId)
    expect(r.error).toBeNull()
    await terminado

    expect(await refunds(seed.orderId)).toHaveLength(1)
    expect(await refunds(o2)).toHaveLength(1)
    const s = await saldo(seed.businessId)
    expect(s.suma).toBe(2 * TOTAL)
    expect(s.balance).toBe(2 * TOTAL)
  })
})

describe('la devolución del pago confirmado', () => {
  it('C. si el asiento falla, el pedido se cancela, no queda cargo y sale un prepay_refund_review', async () => {
    const seed = await pagoUnicoConfirmado()

    const sql = `
      SET client_encoding = 'UTF8';
      BEGIN;
      CREATE FUNCTION public.cax002_asiento_roto() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN RAISE EXCEPTION 'asiento roto a propósito'; END $f$;
      CREATE TRIGGER cax002_asiento_roto BEFORE INSERT ON public.business_charges
        FOR EACH ROW EXECUTE FUNCTION public.cax002_asiento_roto();
      SELECT public.advance_order('${seed.orderId}', '${seed.userId}', 'business', 'cancel', '${JSON.stringify(CANCEL_PARAMS)}') IS NOT NULL;
      SELECT 'VAL|' || status || '|' ||
             (SELECT count(*) FROM public.business_charges WHERE order_id = o.id) || '|' ||
             (SELECT count(*) FROM public.reports WHERE order_id = o.id AND type = 'prepay_refund_review')
        FROM public.orders o WHERE o.id = '${seed.orderId}';
      ROLLBACK;
    `
    const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const proc = spawn(
          'docker',
          [
            'exec',
            '-i',
            DB_CONTAINER,
            'psql',
            '-U',
            'postgres',
            '-d',
            'postgres',
            '-X',
            '-q',
            '-At',
            '-v',
            'ON_ERROR_STOP=1',
          ],
          { stdio: ['pipe', 'pipe', 'pipe'] },
        )
        let stdout = ''
        let stderr = ''
        proc.stdout.on('data', (d) => {
          stdout += String(d)
        })
        proc.stderr.on('data', (d) => {
          stderr += String(d)
        })
        proc.on('error', reject)
        proc.on('close', (code) => resolve({ code, stdout, stderr }))
        proc.stdin.end(Buffer.from(sql, 'utf8'))
      },
    )
    expect(out.code, out.stderr).toBe(0)
    const val = out.stdout.split(/\r?\n/).find((l) => l.startsWith('VAL|'))
    expect(val).toBe('VAL|cancelled|0|1')

    // La transacción terminó en ROLLBACK: nada de esto quedó en la base.
    const restos = execFileSync(
      'docker',
      [
        'exec',
        DB_CONTAINER,
        'psql',
        '-U',
        'postgres',
        '-tAc',
        "select count(*) from pg_proc where proname = 'cax002_asiento_roto'",
      ],
      { encoding: 'utf8' },
    ).trim()
    expect(restos).toBe('0')
  })

  it('D. reabrir y volver a cancelar no duplica el refund_charge ni abre un reporte', async () => {
    const seed = await pagoUnicoConfirmado()

    expect((await cancelar(seed.orderId, seed.userId)).error).toBeNull()
    expect(await refunds(seed.orderId)).toHaveLength(1)

    await setOrderStatus(seed.orderId, 'confirmed')
    expect((await cancelar(seed.orderId, seed.userId)).error).toBeNull()

    const cargos = await refunds(seed.orderId)
    expect(cargos).toHaveLength(1)
    expect(Number(cargos[0]?.amount)).toBe(TOTAL)
    expect(await reportesDeRevision(seed.orderId)).toHaveLength(0)
    const s = await saldo(seed.businessId)
    expect(s.balance).toBe(s.suma)
  })

  it('D2. con un refund_charge que no escribió el trigger, no devuelve dos veces y abre un prepay_refund_review', async () => {
    const seed = await pagoUnicoConfirmado()
    // Un cargo ajeno (como el de `resolve_fraud_claim`, sin reporte), con el MISMO texto que escribe el
    // trigger: la guarda no puede reconocer los suyos por `description`.
    const { data: ajeno, error } = await db
      .from('business_charges')
      .insert({
        business_id: seed.businessId,
        order_id: seed.orderId,
        charge_type: 'refund_charge',
        amount: 20,
        description: 'Pago único confirmado y cancelado — devolución al cliente',
      })
      .select('id')
      .single()
    expect(error).toBeNull()

    expect((await cancelar(seed.orderId, seed.userId)).error).toBeNull()

    const cargos = await refunds(seed.orderId)
    expect(cargos.map((c) => c.id)).toEqual([ajeno?.id])
    expect(await reportesDeRevision(seed.orderId)).toHaveLength(1)
    const { data: o } = await db.from('orders').select('status').eq('id', seed.orderId).single()
    expect(o?.status).toBe('cancelled')
    const s = await saldo(seed.businessId)
    expect(s.suma).toBe(20)
    expect(s.balance).toBe(20)
  })
})
