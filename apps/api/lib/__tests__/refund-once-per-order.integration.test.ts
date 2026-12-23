/**
 * Una sola devolución por pedido, en cualquier orden (CAX-006, Codex lote A R2).
 *
 * Los escritores automáticos de `refund_charge` son la devolución de la cancelación
 * (`handle_prepaid_refund_on_cancel`, 0306) y la aprobación de una cobertura de fraude
 * (`resolve_fraud_claim`, 0309). Los dos toman la fila del pedido `FOR UPDATE` antes de mirar si ya
 * hay una devolución. Si la hay: la cancelación no devuelve y abre un `prepay_refund_review` (0306); la
 * aprobación se niega (`refund_already_registered`) y la reclamación sigue pendiente (0309).
 *
 * QUÉ AMARRA (con las RPC reales por PostgREST y una reclamación por el total, 53.00)
 *   R1  · cancelar → aprobar: la aprobación se niega; queda el cargo automático y nada más.
 *   R1b · tras la negativa, rechazar la reclamación sigue funcionando.
 *   R2  · aprobar → cancelar: un cargo (el de la reclamación) y un `prepay_refund_review`.
 *   R3  · cancelación en vuelo y llega la aprobación: espera el pedido, ve el automático y se niega.
 *   R4  · aprobación en vuelo y cancela `advance_order`: un cargo y un reporte.
 *   R5  · aprobación en vuelo y cancela un `UPDATE` directo (el bloqueo del barrido): un cargo y un reporte.
 *   R6  · dos reclamaciones del pedido aprobadas a la vez: la segunda se niega.
 *   R7  · ya hay un cargo de apelación (con `report_id`): la aprobación se niega.
 *   R8  · en REPEATABLE READ, `resolve_fraud_claim` se niega (exige READ COMMITTED, como el rollback).
 * Ninguna puede terminar en interbloqueo (40P01).
 *
 * LA REVISIÓN SIEMPRE QUEDA ABIERTA (CAX-A-001, Codex, versión final). Antecedente común: el pedido ya tuvo un
 * `prepay_refund_review` sin autor y el admin lo cerró; `uidx_reports_order_fallback` no deja insertar otro.
 *   R9  · otra devolución y cancelación automática (sin autor): se reabre la revisión cerrada, con el motivo nuevo y
 *         quién, cuándo y con qué nota se cerró.
 *   R9b · lo mismo con una revisión descartada sin nota ni autor: queda escrito que estuvo cerrada.
 *   R10 · falla el asiento y cancelación automática: el pedido se cancela igual y la revisión queda abierta.
 *   R11 · con una revisión ya abierta se reutiliza: no se abre otra y el motivo nuevo queda escrito en ella.
 *   R12 · el admin cierra la revisión abierta a la vez que se cancela: la cancelación espera y la deja abierta.
 */
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanup,
  localClient as db,
  type SeededOrder,
  seedPrepaidOrder,
  setOrderStatus,
} from './helpers/local-db'
import { psql, sesionRetenida } from './helpers/psql-session'

const CUSTOMER = 'e2e00000-0000-4000-8000-000000000003'
// seedPrepaidOrder: 50 de pedido + 3 de envío.
const TOTAL = 53

const sembrados: SeededOrder[] = []

afterEach(async () => {
  while (sembrados.length) {
    const s = sembrados.pop()
    if (s) {
      await db.from('business_charges').delete().eq('order_id', s.orderId)
      await db.from('reports').delete().eq('order_id', s.orderId)
      await db.from('order_event_log').delete().eq('order_id', s.orderId)
      await db.from('business_charges').delete().eq('business_id', s.businessId)
      await cleanup(s)
    }
  }
})

/** El id con que la 0306 escribe la devolución automática del pedido. */
function idAutomatico(orderId: string) {
  const h = createHash('md5').update(`handle_prepaid_refund_on_cancel:${orderId}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** Un pago único aceptado y confirmado por el negocio, en un negocio propio. */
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

/** Una reclamación de cobertura pendiente por el total del pedido. */
async function reclamacion(seed: SeededOrder) {
  const { data, error } = await db.rpc('create_fraud_claim', {
    p_order_id: seed.orderId,
    p_business_user_id: seed.userId,
    p_amount: TOTAL,
    p_reason: 'CAX-006: el cliente no pagó',
  })
  if (error) throw new Error(`no se pudo crear la reclamación: ${error.message}`)
  return (data as { id: string }).id
}

const CANCEL_PARAMS = { reason: 'business_cancelled', cancelReasonDetail: 'other' }

const cancelar = (seed: SeededOrder) =>
  db.rpc('advance_order', {
    p_order_id: seed.orderId,
    p_actor_user_id: seed.userId,
    p_actor_role: 'business',
    p_action: 'cancel',
    p_params: CANCEL_PARAMS,
  })

const resolver = (seed: SeededOrder, claimId: string, aprobar: boolean) =>
  db.rpc('resolve_fraud_claim', {
    p_claim_id: claimId,
    p_resolver: seed.userId,
    p_approve: aprobar,
  })

async function devoluciones(orderId: string) {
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
    .select('id,status')
    .eq('order_id', orderId)
    .eq('type', 'prepay_refund_review')
  return data ?? []
}

async function estadoReclamacion(claimId: string) {
  const { data } = await db
    .from('fraud_coverage_claims')
    .select('status')
    .eq('id', claimId)
    .single()
  return data?.status
}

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

/** La negativa de la 0309, sin interbloqueo de por medio. */
function esNegativa(error: { code?: string; hint?: string; message?: string } | null) {
  expect(error?.code, JSON.stringify(error)).not.toBe('40P01')
  expect(error?.code, JSON.stringify(error)).toBe('P0001')
  expect(error?.hint).toBe('refund_already_registered')
}

describe('una sola devolución por pedido (CAX-006)', () => {
  it('R1. cancelar y después aprobar: la aprobación se niega y queda solo el cargo automático', async () => {
    const seed = await pagoUnicoConfirmado()
    const claim = await reclamacion(seed)

    expect((await cancelar(seed)).error).toBeNull()
    esNegativa((await resolver(seed, claim, true)).error)

    const cargos = await devoluciones(seed.orderId)
    expect(cargos).toHaveLength(1)
    expect(cargos[0]?.id).toBe(idAutomatico(seed.orderId))
    expect(Number(cargos[0]?.amount)).toBe(TOTAL)
    expect(await estadoReclamacion(claim)).toBe('pending')
    const { data: reportes } = await db.from('reports').select('id').eq('order_id', seed.orderId)
    expect(reportes ?? []).toHaveLength(0)
    expect(await saldo(seed.businessId)).toEqual({ balance: TOTAL, suma: TOTAL })
  })

  it('R1b. tras la negativa, la reclamación se puede rechazar', async () => {
    const seed = await pagoUnicoConfirmado()
    const claim = await reclamacion(seed)

    expect((await cancelar(seed)).error).toBeNull()
    esNegativa((await resolver(seed, claim, true)).error)
    const rechazo = await resolver(seed, claim, false)

    expect(rechazo.error).toBeNull()
    expect(await estadoReclamacion(claim)).toBe('rejected')
    expect(await devoluciones(seed.orderId)).toHaveLength(1)
  })

  it('R2. aprobar y después cancelar: un cargo (el de la reclamación) y un prepay_refund_review', async () => {
    const seed = await pagoUnicoConfirmado()
    const claim = await reclamacion(seed)

    expect((await resolver(seed, claim, true)).error).toBeNull()
    expect((await cancelar(seed)).error).toBeNull()

    const cargos = await devoluciones(seed.orderId)
    expect(cargos).toHaveLength(1)
    expect(cargos[0]?.id).not.toBe(idAutomatico(seed.orderId))
    const revisiones = await reportesDeRevision(seed.orderId)
    expect(revisiones).toHaveLength(1)
    expect(revisiones[0]?.status).toBe('open')
    const { data: o } = await db.from('orders').select('status').eq('id', seed.orderId).single()
    expect(o?.status).toBe('cancelled')
    expect(await saldo(seed.businessId)).toEqual({ balance: TOTAL, suma: TOTAL })
  })

  it('R3. con la cancelación en vuelo, la aprobación espera el pedido y se niega', async () => {
    const seed = await pagoUnicoConfirmado()
    const claim = await reclamacion(seed)

    const { terminado } = await sesionRetenida(
      `r3-${seed.orderId}`,
      `SELECT public.advance_order('${seed.orderId}', '${seed.userId}', 'business', 'cancel', '${JSON.stringify(CANCEL_PARAMS)}') IS NOT NULL;`,
    )
    const r = await resolver(seed, claim, true)
    await terminado

    esNegativa(r.error)
    const cargos = await devoluciones(seed.orderId)
    expect(cargos.map((c) => c.id)).toEqual([idAutomatico(seed.orderId)])
    expect(await estadoReclamacion(claim)).toBe('pending')
    const { data: reportes } = await db.from('reports').select('id').eq('order_id', seed.orderId)
    expect(reportes ?? []).toHaveLength(0)
    expect(await saldo(seed.businessId)).toEqual({ balance: TOTAL, suma: TOTAL })
  })

  it('R4. con la aprobación en vuelo, la cancelación por advance_order deja un cargo y un reporte', async () => {
    const seed = await pagoUnicoConfirmado()
    const claim = await reclamacion(seed)

    const { terminado } = await sesionRetenida(
      `r4-${seed.orderId}`,
      `SELECT public.resolve_fraud_claim('${claim}', '${seed.userId}', true, NULL) IS NOT NULL;`,
    )
    const r = await cancelar(seed)
    await terminado

    expect(r.error, JSON.stringify(r.error)).toBeNull()
    const cargos = await devoluciones(seed.orderId)
    expect(cargos).toHaveLength(1)
    expect(cargos[0]?.id).not.toBe(idAutomatico(seed.orderId))
    expect(await reportesDeRevision(seed.orderId)).toHaveLength(1)
    expect(await estadoReclamacion(claim)).toBe('approved')
  })

  it('R5. con la aprobación en vuelo, la cancelación por UPDATE directo deja un cargo y un reporte', async () => {
    // Es un UPDATE directo de `orders`, con la misma semántica de bloqueo que el barrido
    // `cancel_expired_prepay_orders` (un UPDATE sin `SELECT … FOR UPDATE` previo, que pide
    // FOR NO KEY UPDATE sobre la fila). No es el barrido real: ese solo cancela pedidos en
    // `pending_acceptance` (`0287:67`), y un pago único en ese estado nunca está confirmado, porque
    // `confirm_delivery_payment` exige el pedido aceptado (`0302:258-262`); así que el barrido real no
    // llega a la rama de devolución. Lo que se prueba aquí es el candado, no ese camino.
    const seed = await pagoUnicoConfirmado()
    const claim = await reclamacion(seed)

    const { terminado } = await sesionRetenida(
      `r5-${seed.orderId}`,
      `SELECT public.resolve_fraud_claim('${claim}', '${seed.userId}', true, NULL) IS NOT NULL;`,
    )
    const r = await db
      .from('orders')
      .update({ status: 'cancelled', cancel_reason: 'pending_acceptance_timeout' })
      .eq('id', seed.orderId)
    await terminado

    expect(r.error, JSON.stringify(r.error)).toBeNull()
    const cargos = await devoluciones(seed.orderId)
    expect(cargos).toHaveLength(1)
    expect(cargos[0]?.id).not.toBe(idAutomatico(seed.orderId))
    expect(await reportesDeRevision(seed.orderId)).toHaveLength(1)
  })

  it('R6. dos reclamaciones del pedido aprobadas a la vez: la segunda se niega', async () => {
    const seed = await pagoUnicoConfirmado()
    const c1 = await reclamacion(seed)
    const c2 = await reclamacion(seed)

    const { terminado } = await sesionRetenida(
      `r6-${seed.orderId}`,
      `SELECT public.resolve_fraud_claim('${c1}', '${seed.userId}', true, NULL) IS NOT NULL;`,
    )
    const r = await resolver(seed, c2, true)
    await terminado

    esNegativa(r.error)
    expect(await devoluciones(seed.orderId)).toHaveLength(1)
    expect(await estadoReclamacion(c1)).toBe('approved')
    expect(await estadoReclamacion(c2)).toBe('pending')
    expect(await saldo(seed.businessId)).toEqual({ balance: TOTAL, suma: TOTAL })
  })

  it('R8. en REPEATABLE READ, resolve_fraud_claim se niega: ni aprueba ni carga', async () => {
    const seed = await pagoUnicoConfirmado()
    const claim = await reclamacion(seed)

    // Si la llamada pasara, el COMMIT dejaría la reclamación aprobada y el cargo escrito.
    const r = await psql(
      `BEGIN ISOLATION LEVEL REPEATABLE READ;
       SELECT (public.resolve_fraud_claim('${claim}', '${seed.userId}', true, NULL)).status;
       COMMIT;`,
    )

    expect(r.code, 'la llamada en REPEATABLE READ debió negarse').not.toBe(0)
    expect(r.stderr).toContain('exige READ COMMITTED')
    expect(await estadoReclamacion(claim)).toBe('pending')
    expect(await devoluciones(seed.orderId)).toHaveLength(0)
  })

  it('R7. con un cargo de apelación ya registrado, la aprobación se niega', async () => {
    const seed = await pagoUnicoConfirmado()
    const claim = await reclamacion(seed)
    const { data: apelacion, error: errReporte } = await db
      .from('reports')
      .insert({
        type: 'rejected_proof_disputed',
        status: 'open',
        order_id: seed.orderId,
        business_id: seed.businessId,
        description: 'CAX-006: apelación aprobada y reembolsada',
        created_by: seed.userId,
      })
      .select('id')
      .single()
    expect(errReporte).toBeNull()
    // Como lo escribe `register_appeal_refund` (0124): con `report_id`, por el total.
    const { error: errCargo } = await db.from('business_charges').insert({
      business_id: seed.businessId,
      order_id: seed.orderId,
      report_id: apelacion?.id,
      charge_type: 'refund_charge',
      amount: TOTAL,
      description: 'Devolución por apelación aprobada — comprobante rechazado erróneamente',
    })
    expect(errCargo).toBeNull()

    esNegativa((await resolver(seed, claim, true)).error)
    expect(await devoluciones(seed.orderId)).toHaveLength(1)
    expect(await estadoReclamacion(claim)).toBe('pending')
  })

  // ── La revisión siempre queda abierta (CAX-A-001) ─────────────────────────────
  /** Un `prepay_refund_review` de antes, como los que abre el sistema (sin autor). */
  /** Las 22:30 del 19 en Lima ya son el 20 en UTC: la descripción lleva la hora de Lima. */
  const CERRADA = '2026-12-20T03:30:00Z'
  async function revisionPrevia(seed: SeededOrder, status: 'open' | 'resolved' | 'dismissed') {
    const cierre =
      status === 'resolved'
        ? {
            resolution_note: 'Nada que devolver',
            resolved_by: seed.userId,
            resolved_at: CERRADA,
          }
        : {}
    const { data, error } = await db
      .from('reports')
      .insert({
        type: 'prepay_refund_review',
        status,
        order_id: seed.orderId,
        business_id: seed.businessId,
        description: 'Revisión anterior',
        created_by: null,
        ...cierre,
      })
      .select('id')
      .single()
    if (error) throw new Error(`revisión previa: ${error.message}`)
    return data.id
  }
  const revisiones = async (orderId: string) => {
    const { data } = await db
      .from('reports')
      .select('id,status,description,resolved_by,resolved_at')
      .eq('order_id', orderId)
      .eq('type', 'prepay_refund_review')
    return data ?? []
  }
  /** Un `refund_charge` parcial que no escribió la cancelación. */
  const cargoAjeno = (seed: SeededOrder) =>
    db.from('business_charges').insert({
      business_id: seed.businessId,
      order_id: seed.orderId,
      charge_type: 'refund_charge',
      amount: 10,
      description: 'Devolución parcial anterior',
    })
  /** Cancelación automática: sin autor (`cancelled_by` nulo). */
  const cancelarSinAutor = (seed: SeededOrder) =>
    db
      .from('orders')
      .update({ status: 'cancelled', cancel_reason: 'pending_acceptance_timeout' })
      .eq('id', seed.orderId)

  it('R9. con la revisión anterior cerrada y otra devolución, la cancelación automática la reabre', async () => {
    const seed = await pagoUnicoConfirmado()
    const previa = await revisionPrevia(seed, 'resolved')
    expect((await cargoAjeno(seed)).error).toBeNull()

    expect((await cancelarSinAutor(seed)).error).toBeNull()

    const r = await revisiones(seed.orderId)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ id: previa, status: 'open', resolved_by: null, resolved_at: null })
    expect(r[0]?.description).toContain('ya tiene otra devolución registrada')
    // Lo que se decidió la primera vez no se pierde al reabrir.
    expect(r[0]?.description).toContain(
      `Revisión anterior cerrada (resolved) el 2026-12-19 22:30 por ${seed.userId}: Nada que devolver`,
    )
    expect((await devoluciones(seed.orderId)).map((c) => Number(c.amount))).toEqual([10])
    expect(await saldo(seed.businessId)).toEqual({ balance: 10, suma: 10 })
  })

  it('R9b. una revisión descartada sin nota ni autor también deja escrito que estuvo cerrada', async () => {
    const seed = await pagoUnicoConfirmado()
    const previa = await revisionPrevia(seed, 'dismissed')
    expect((await cargoAjeno(seed)).error).toBeNull()

    expect((await cancelarSinAutor(seed)).error).toBeNull()

    const r = await revisiones(seed.orderId)
    expect(r.map((x) => [x.id, x.status])).toEqual([[previa, 'open']])
    expect(r[0]?.description).toContain('Revisión anterior cerrada (dismissed): sin nota')
  })

  it('R10. con la revisión anterior cerrada y el asiento roto, el pedido se cancela y la revisión queda abierta', async () => {
    const seed = await pagoUnicoConfirmado()
    await revisionPrevia(seed, 'resolved')

    const r = await psql(`BEGIN;
      CREATE FUNCTION public.caxa001_asiento_roto() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN RAISE EXCEPTION 'asiento roto a propósito'; END $f$;
      CREATE TRIGGER caxa001_asiento_roto BEFORE INSERT ON public.business_charges
        FOR EACH ROW EXECUTE FUNCTION public.caxa001_asiento_roto();
      UPDATE public.orders SET status = 'cancelled', cancel_reason = 'pending_acceptance_timeout'
       WHERE id = '${seed.orderId}';
      SELECT o.status || '|' || (SELECT count(*) FROM public.business_charges WHERE order_id = o.id) || '|' ||
             (SELECT string_agg(r.status || ':' || (r.description LIKE '%asiento roto a propósito%'), ',')
                FROM public.reports r WHERE r.order_id = o.id AND r.type = 'prepay_refund_review')
        FROM public.orders o WHERE o.id = '${seed.orderId}';
      ROLLBACK;`)

    expect(r.code, r.stderr).toBe(0)
    expect(r.lineas).toEqual(['cancelled|0|open:true'])
  })

  it('R11. con una revisión ya abierta no se abre otra y el motivo nuevo queda escrito en ella', async () => {
    const seed = await pagoUnicoConfirmado()
    const previa = await revisionPrevia(seed, 'open')
    expect((await cargoAjeno(seed)).error).toBeNull()

    expect((await cancelar(seed)).error).toBeNull()

    const r = await revisiones(seed.orderId)
    expect(r.map((x) => [x.id, x.status])).toEqual([[previa, 'open']])
    expect(r[0]?.description).toContain('Revisión anterior')
    expect(r[0]?.description).toContain('ya tiene otra devolución registrada')
  })

  it('R12. si el admin cierra la revisión mientras se cancela, la cancelación espera y la deja abierta', async () => {
    const seed = await pagoUnicoConfirmado()
    const previa = await revisionPrevia(seed, 'open')
    expect((await cargoAjeno(seed)).error).toBeNull()

    const { terminado } = await sesionRetenida(
      `r12-${seed.orderId}`,
      `UPDATE public.reports SET status = 'resolved', resolved_at = now() WHERE id = '${previa}';`,
    )
    const r = await cancelarSinAutor(seed)
    await terminado

    expect(r.error, JSON.stringify(r.error)).toBeNull()
    expect((await revisiones(seed.orderId)).filter((x) => x.status === 'open')).toHaveLength(1)
  })
})
