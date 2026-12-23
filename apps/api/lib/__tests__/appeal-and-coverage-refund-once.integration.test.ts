/**
 * Apelación y cobertura de fraude no devuelven dos veces el mismo pedido (CAX-006, Codex lote A R3; DA-32 (d), Jesús
 * 2026-12-22).
 *
 * El reembolso de una apelación tiene dos pasos: el admin la aprueba (`resolve_appeal`), envía el Yape o Plin y
 * registra la captura (`register_appeal_refund`). La exclusividad se decide en el PRIMERO, antes de que salga dinero;
 * el segundo nunca se niega por otra devolución, porque registra una transferencia que ya se hizo.
 *
 * QUÉ AMARRA (RPC reales por PostgREST, con el admin autenticado)
 *   A1 · aprobar la apelación y registrar el reembolso funciona: un cargo, y el reporte queda `completed`.
 *   A2 · cobertura aprobada → aprobar la apelación se niega: sigue `pending` y queda un solo cargo.
 *   A3 · apelación aprobada con el reembolso pendiente → aprobar la cobertura se niega; el reembolso se registra.
 *   A4 · cobertura en vuelo y llega la apelación: espera el pedido y se niega.
 *   A5 · apelación en vuelo y llega la cobertura: espera el pedido y se niega.
 *   A6 · tras la negativa de A2, rechazar la apelación sigue funcionando.
 *   A7 · con la apelación rechazada, la cobertura se aprueba.
 *   A8 · registrar dos veces el mismo reembolso se niega y no carga otro.
 *   A9 · en REPEATABLE READ, aprobar la apelación se niega.
 *   A10 · con otra devolución ya en el libro, registrar lo que el admin envió NO se niega.
 *   A11 · sin aprobar o rechazada, el reembolso no se registra.
 *   A12 · quien registra el reembolso es siempre el de la sesión, aunque mande el UUID de otra persona (CAX-A-003).
 * Ninguna puede terminar en interbloqueo (40P01).
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@tindivo/supabase'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cleanup, localClient as db, type SeededOrder, seedPrepaidOrder } from './helpers/local-db'
import { sesionRetenida } from './helpers/psql-session'

const URL_LOCAL = 'http://127.0.0.1:54321'
const ANON_KEY =
  process.env.SUPABASE_ANON_KEY ??
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
// seedPrepaidOrder: 50 de pedido + 3 de envío.
const TOTAL = 53

let admin: SupabaseClient<Database>
let adminId = ''
const sembrados: SeededOrder[] = []

beforeAll(async () => {
  admin = createClient<Database>(URL_LOCAL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await admin.auth.signInWithPassword({
    email: 'admin@e2e.local',
    password: 'e2e-password-12345',
  })
  if (error) throw new Error(`login admin: ${error.message}`)
  adminId = data.user.id
})

afterEach(async () => {
  while (sembrados.length) {
    const s = sembrados.pop()
    if (!s) continue
    await db.from('business_charges').delete().eq('order_id', s.orderId)
    await db.from('customer_incidents').delete().eq('order_id', s.orderId)
    await db.from('reports').delete().eq('order_id', s.orderId)
    await db.from('order_event_log').delete().eq('order_id', s.orderId)
    await cleanup(s)
  }
})

/** Un prepago cancelado por comprobante rechazado, con su apelación y una reclamación de cobertura pendientes. */
async function escenario() {
  const seed = await seedPrepaidOrder()
  sembrados.push(seed)
  const { data: claim, error: errClaim } = await db.rpc('create_fraud_claim', {
    p_order_id: seed.orderId,
    p_business_user_id: seed.userId,
    p_amount: TOTAL,
    p_reason: 'CAX-006: el cliente no pagó',
  })
  if (errClaim) throw new Error(`reclamación: ${errClaim.message}`)
  const { error: errCancel } = await db
    .from('orders')
    .update({ status: 'cancelled', cancel_reason: 'proof_rejected_final' })
    .eq('id', seed.orderId)
  if (errCancel) throw new Error(`cancelar: ${errCancel.message}`)
  const { data: reporte, error: errReporte } = await db
    .from('reports')
    .insert({
      type: 'rejected_proof_disputed',
      status: 'open',
      appeal_status: 'pending',
      order_id: seed.orderId,
      business_id: seed.businessId,
      // `resolve_appeal` lo copia a la falta si se resuelve a favor del restaurante.
      customer_phone: '+51999000222',
      description: 'CAX-006: el cliente apela',
      created_by: seed.userId,
    })
    .select('id')
    .single()
  if (errReporte) throw new Error(`apelación: ${errReporte.message}`)
  return { seed, claimId: (claim as { id: string }).id, reportId: reporte.id }
}

type Escenario = Awaited<ReturnType<typeof escenario>>

const resolverApelacion = (e: Escenario, p_resolution: 'favor_cliente' | 'favor_restaurante') =>
  admin.rpc('resolve_appeal', { p_report_id: e.reportId, p_resolution })
const registrarReembolso = (e: Escenario) =>
  admin.rpc('register_appeal_refund', {
    p_report_id: e.reportId,
    p_amount: TOTAL,
    p_refund_proof_path: `refunds/${e.reportId}.png`,
    p_admin_user_id: adminId,
  })
const aprobarCobertura = (e: Escenario) =>
  db.rpc('resolve_fraud_claim', {
    p_claim_id: e.claimId,
    p_resolver: adminId,
    p_approve: true,
  })

async function foto(e: Escenario) {
  const { data: cargos } = await db
    .from('business_charges')
    .select('amount')
    .eq('order_id', e.seed.orderId)
    .eq('charge_type', 'refund_charge')
  const { data: r } = await db
    .from('reports')
    .select('appeal_status,refund_status')
    .eq('id', e.reportId)
    .single()
  const { data: c } = await db
    .from('fraud_coverage_claims')
    .select('status')
    .eq('id', e.claimId)
    .single()
  const { data: b } = await db
    .from('businesses')
    .select('balance_due')
    .eq('id', e.seed.businessId)
    .single()
  return {
    cargos: (cargos ?? []).map((x) => Number(x.amount)),
    apelacion: r?.appeal_status,
    reembolso: r?.refund_status,
    cobertura: c?.status,
    saldo: Number(b?.balance_due),
  }
}

function seNiega(error: { code?: string; hint?: string } | null, hint: string) {
  expect(error?.code, JSON.stringify(error)).toBe('P0001')
  expect(error?.hint).toBe(hint)
}

const SOLO_COBERTURA = {
  cargos: [TOTAL],
  apelacion: 'pending',
  reembolso: null,
  cobertura: 'approved',
  saldo: TOTAL,
}

describe('apelación y cobertura: una sola devolución por pedido (CAX-006)', () => {
  it('A1. aprobar la apelación y registrar el reembolso deja un cargo y el reporte completo', async () => {
    const e = await escenario()
    expect((await resolverApelacion(e, 'favor_cliente')).error).toBeNull()
    const r = await registrarReembolso(e)

    expect(r.error, JSON.stringify(r.error)).toBeNull()
    expect(await foto(e)).toEqual({
      cargos: [TOTAL],
      apelacion: 'approved',
      reembolso: 'completed',
      cobertura: 'pending',
      saldo: TOTAL,
    })
  })

  it('A2. con la cobertura aprobada, aprobar la apelación se niega antes de que salga dinero', async () => {
    const e = await escenario()
    expect((await aprobarCobertura(e)).error).toBeNull()

    seNiega((await resolverApelacion(e, 'favor_cliente')).error, 'refund_already_registered')
    expect(await foto(e)).toEqual(SOLO_COBERTURA)
  })

  it('A3. con la apelación aprobada y el reembolso pendiente, la cobertura se niega y el reembolso se registra', async () => {
    const e = await escenario()
    expect((await resolverApelacion(e, 'favor_cliente')).error).toBeNull()

    seNiega((await aprobarCobertura(e)).error, 'appeal_refund_pending')
    expect((await registrarReembolso(e)).error).toBeNull()
    seNiega((await aprobarCobertura(e)).error, 'refund_already_registered')
    expect(await foto(e)).toMatchObject({ cargos: [TOTAL], cobertura: 'pending', saldo: TOTAL })
  })

  it('A4. con la cobertura en vuelo, aprobar la apelación espera el pedido y se niega', async () => {
    const e = await escenario()
    const { terminado } = await sesionRetenida(
      `a4-${e.seed.orderId}`,
      `SELECT public.resolve_fraud_claim('${e.claimId}', '${adminId}', true, NULL) IS NOT NULL;`,
    )
    const r = await resolverApelacion(e, 'favor_cliente')
    await terminado

    seNiega(r.error, 'refund_already_registered')
    expect(await foto(e)).toEqual(SOLO_COBERTURA)
  })

  it('A5. con la aprobación de la apelación en vuelo, la cobertura espera el pedido y se niega', async () => {
    const e = await escenario()
    const claims = JSON.stringify({ sub: adminId, role: 'authenticated' })
    const { terminado } = await sesionRetenida(
      `a5-${e.seed.orderId}`,
      `SELECT set_config('request.jwt.claims', '${claims}', true);
       SELECT public.resolve_appeal('${e.reportId}', 'favor_cliente', NULL);`,
    )
    const r = await aprobarCobertura(e)
    await terminado

    seNiega(r.error, 'appeal_refund_pending')
    expect(await foto(e)).toEqual({
      cargos: [],
      apelacion: 'approved',
      reembolso: 'pending',
      cobertura: 'pending',
      saldo: 0,
    })
  })

  it('A6. tras la negativa, la apelación se puede rechazar', async () => {
    const e = await escenario()
    expect((await aprobarCobertura(e)).error).toBeNull()
    seNiega((await resolverApelacion(e, 'favor_cliente')).error, 'refund_already_registered')

    expect((await resolverApelacion(e, 'favor_restaurante')).error).toBeNull()
    expect(await foto(e)).toEqual({ ...SOLO_COBERTURA, apelacion: 'rejected' })
  })

  it('A7. con la apelación rechazada, la cobertura se aprueba', async () => {
    const e = await escenario()
    expect((await resolverApelacion(e, 'favor_restaurante')).error).toBeNull()

    expect((await aprobarCobertura(e)).error).toBeNull()
    expect(await foto(e)).toEqual({ ...SOLO_COBERTURA, apelacion: 'rejected' })
  })

  it('A8. registrar dos veces el mismo reembolso se niega y no carga otro', async () => {
    const e = await escenario()
    expect((await resolverApelacion(e, 'favor_cliente')).error).toBeNull()
    expect((await registrarReembolso(e)).error).toBeNull()

    const otra = await registrarReembolso(e)
    expect(otra.error?.code).toBe('P0001')
    expect(otra.error?.message).toContain('ya fue completada')
    expect((await foto(e)).cargos).toEqual([TOTAL])
  })

  it('A10. registrar una transferencia ya enviada no se niega porque exista otra devolución', async () => {
    const e = await escenario()
    expect((await resolverApelacion(e, 'favor_cliente')).error).toBeNull()
    // Hoy ninguna función llega aquí; una fila anterior a la 0310, sí. El dinero ya salió: tiene que quedar escrito.
    const { error } = await db.from('business_charges').insert({
      business_id: e.seed.businessId,
      order_id: e.seed.orderId,
      charge_type: 'refund_charge',
      amount: 10,
      description: 'A10: devolución anterior',
    })
    expect(error, JSON.stringify(error)).toBeNull()

    expect((await registrarReembolso(e)).error).toBeNull()
    const f = await foto(e)
    expect(f.cargos.sort((a, b) => a - b)).toEqual([10, TOTAL])
    expect(f.reembolso).toBe('completed')
  })

  it('A11. sin aprobar o rechazada, el reembolso no se registra', async () => {
    const e = await escenario()
    expect((await registrarReembolso(e)).error?.code).toBe('P0001')
    expect((await resolverApelacion(e, 'favor_restaurante')).error).toBeNull()
    expect((await registrarReembolso(e)).error?.code).toBe('P0001')
    expect(await foto(e)).toMatchObject({ cargos: [], apelacion: 'rejected', saldo: 0 })
  })

  it.each([
    ['el UUID de otra persona', (e: Escenario) => e.seed.userId],
    ['el autor nulo', () => null],
  ])('A12. registrar el reembolso con %s lo deja a nombre del admin de la sesión', async (_caso, autor) => {
    const e = await escenario()
    expect((await resolverApelacion(e, 'favor_cliente')).error).toBeNull()

    const r = await admin.rpc('register_appeal_refund', {
      p_report_id: e.reportId,
      p_amount: TOTAL,
      p_refund_proof_path: `refunds/${e.reportId}.png`,
      p_admin_user_id: autor(e) as string,
    })

    expect(r.error, JSON.stringify(r.error)).toBeNull()
    const { data: eventos } = await db
      .from('order_event_log')
      .select('actor_user_id')
      .eq('order_id', e.seed.orderId)
      .eq('event_type', 'order.refund_registered')
    expect(eventos).toEqual([{ actor_user_id: adminId }])
    expect(await foto(e)).toMatchObject({ cargos: [TOTAL], reembolso: 'completed' })
  })

  it('A9. en REPEATABLE READ, aprobar la apelación se niega', async () => {
    const e = await escenario()
    const claims = JSON.stringify({ sub: adminId, role: 'authenticated' })
    await expect(
      (async () => {
        const { terminado } = await sesionRetenida(
          `a9-${e.seed.orderId}`,
          `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
           SELECT set_config('request.jwt.claims', '${claims}', true);
           DO $$ BEGIN
             PERFORM public.resolve_appeal('${e.reportId}', 'favor_cliente', NULL);
             RAISE EXCEPTION 'no se negó';
           EXCEPTION WHEN raise_exception THEN
             IF SQLERRM NOT LIKE '%exige READ COMMITTED%' THEN RAISE; END IF;
           END $$;`,
        )
        await terminado
      })(),
    ).resolves.toBeUndefined()
    expect((await foto(e)).apelacion).toBe('pending')
  })
})
