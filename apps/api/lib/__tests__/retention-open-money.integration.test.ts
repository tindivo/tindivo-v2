/**
 * CAX-BS-001 (Codex, versión final): la purga por plazo no borra la evidencia de un dinero que sigue abierto (0314).
 *
 * La 0285 contaba el plazo solo desde `created_at`: un reclamo de hace años, aprobado HOY con su cargo por cobrar, perdía
 * esa misma noche el motivo, la nota y la imagen. Aquí se resuelve con las RPC vivas y corre la política completa
 * (`applyRetentionPolicy`, con su borrado en Storage) contra la base y el Storage locales.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  applyRetentionPolicy,
  SupabaseDataRetentionRepository,
  SupabaseProofStorage,
} from '@tindivo/backend/retention'
import { createLogger } from '@tindivo/backend/shared'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  localClient as db,
  E2E,
  type SeededOrder,
  seedContraentregaOrder,
  uploadProofObject,
} from './helpers/local-db'
import { psql, sesionRetenida } from './helpers/psql-session'

vi.setConfig({ hookTimeout: 180_000, testTimeout: 90_000 })

const run = crypto.randomUUID().slice(0, 8)
const SETTING =
  '{"cashRecordsYears": 5, "reportsMonths": 24, "customerIncidentsMonths": 24, "phoneRestrictionsMonths": 24}'
/** Un segundo antes del corte de cada plazo: lo más nuevo que ya venció. */
const VENCIDO = `(public.retention_cash_cutoff() - interval '1 second')`
const VENCIDO_REPORTE = `(public.retention_cutoff('reportsMonths') - interval '1 second')`
const VIEJO = `(now() - interval '7 years')`
const ID = /^[0-9a-f-]{36}$/

const pedidos: SeededOrder[] = []
const rutas: string[] = []
let ajusteOriginal = ''
let adminId = ''

async function sql(consulta: string): Promise<string> {
  const r = await psql(consulta)
  if (r.code !== 0) throw new Error(r.stderr)
  return r.lineas.join('\n')
}

/** La política completa, como la corre el job de las 04:45. */
async function purgar() {
  const resumen = await applyRetentionPolicy({
    retention: new SupabaseDataRetentionRepository(() => db),
    storage: new SupabaseProofStorage(() => db),
    logger: createLogger({ module: 'test', sink: { write: () => {} } }),
  })
  for (const [categoria, s] of Object.entries(resumen)) expect(s.failed, categoria).toBe(0)
}

/** `false` solo si Storage dice que el objeto no existe. */
async function existe(ruta: string): Promise<boolean> {
  const { data, error } = await db.storage.from('payment-proofs').download(ruta)
  if (!error) return data !== null
  if ((error as { statusCode?: string }).statusCode === '404') return false
  throw new Error(`Storage: ${JSON.stringify(error)}`)
}

async function pedidoNuevo(): Promise<SeededOrder> {
  const p = await seedContraentregaOrder()
  pedidos.push(p)
  return p
}

/** Un reclamo pendiente anterior al corte, con su propia imagen y sin otra fila que la use. */
async function reclamoAntiguo() {
  const pedido = await pedidoNuevo()
  const ruta = await uploadProofObject(pedido.userId, pedido.orderId, 1)
  rutas.push(ruta)
  const id = await sql(`insert into public.fraud_coverage_claims
      (order_id, business_id, amount, reason, evidence_url, status, created_at)
    values ('${pedido.orderId}', '${pedido.businessId}', 33.30, 'motivo ${run}', '${ruta}', 'pending', ${VENCIDO})
    returning id;`)
  expect(id).toMatch(ID)
  return { id, ruta, pedido }
}

const resolver = async (id: string, aprobar: boolean) => {
  const { error } = await db.rpc('resolve_fraud_claim', {
    p_claim_id: id,
    p_resolver: adminId,
    p_approve: aprobar,
    p_note: `nota ${run}`,
  })
  expect(error).toBeNull()
}
const reclamo = (id: string) =>
  sql(`select concat_ws('|', status, reason, coalesce(resolution_note, '∅'), coalesce(evidence_url, '∅'))
         from public.fraud_coverage_claims where id = '${id}';`)
const cargos = (pedido: SeededOrder) =>
  sql(`select coalesce(string_agg(charge_type || ' ' || amount || ' ' || status, ','), 'ninguno')
         from public.business_charges where order_id = '${pedido.orderId}';`)
/** Resuelto hace tanto que el plazo ya venció también desde ahí. */
const envejecerResolucion = (id: string) =>
  sql(`update public.fraud_coverage_claims set resolved_at = ${VENCIDO} where id = '${id}';`)

async function seConserva(c: { id: string; ruta: string }, estado: string) {
  await purgar()
  expect(await reclamo(c.id)).toBe(`${estado}|motivo ${run}|nota ${run}|${c.ruta}`)
  expect(await existe(c.ruta)).toBe(true)
}
async function seBorra(c: { id: string; ruta: string }, estado: string) {
  await purgar()
  expect(await reclamo(c.id)).toBe(`${estado}|Dato eliminado|∅|∅`)
  expect(await existe(c.ruta)).toBe(false)
}

beforeAll(async () => {
  ajusteOriginal = await sql(
    `select coalesce((select value::text from public.app_settings where key = 'data_retention'), '');`,
  )
  await sql(`insert into public.app_settings (key, value) values ('data_retention', '${SETTING}'::jsonb)
             on conflict (key) do update set value = excluded.value;`)
  adminId = await sql(`select user_id from public.user_roles where role = 'admin' limit 1;`)
  expect(adminId).toMatch(ID)
})

afterAll(async () => {
  await sql(
    ajusteOriginal
      ? `update public.app_settings set value = '${ajusteOriginal}'::jsonb where key = 'data_retention';`
      : `delete from public.app_settings where key = 'data_retention';`,
  )
  for (const p of pedidos) {
    await sql(`delete from public.domain_events where aggregate_id in
                 (select id from public.cash_settlements where business_id = '${p.businessId}');
               delete from public.cash_settlements where business_id = '${p.businessId}';
               delete from public.business_charges where order_id = '${p.orderId}';
               delete from public.reports where order_id = '${p.orderId}';
               delete from public.retention_storage_tombstones where path like '${p.userId}/%';`)
    await cleanup(p)
  }
  if (rutas.length) await db.storage.from('payment-proofs').remove(rutas)
})

describe('reclamos antifraude: el plazo no corre mientras su dinero está abierto', () => {
  it('uno anterior al corte, aprobado ahora y con el cargo por cobrar: la purga no toca nota, motivo ni imagen', async () => {
    const c = await reclamoAntiguo()
    await resolver(c.id, true)
    expect(await cargos(c.pedido)).toBe('refund_charge 33.30 pending')
    await seConserva(c, 'approved')
    expect(await cargos(c.pedido)).toBe('refund_charge 33.30 pending')
  })

  it('rechazado ahora: no debe nada, pero el plazo cuenta desde la resolución', async () => {
    const c = await reclamoAntiguo()
    await resolver(c.id, false)
    expect(await cargos(c.pedido)).toBe('ninguno')
    await seConserva(c, 'rejected')
  })

  it('aprobado hace años con el cargo todavía por cobrar: tampoco', async () => {
    const c = await reclamoAntiguo()
    await resolver(c.id, true)
    await envejecerResolucion(c.id)
    await seConserva(c, 'approved')
  })

  it('el cargo se cobró hace poco: el plazo cuenta desde el cobro; vencido también ese, se borra', async () => {
    const c = await reclamoAntiguo()
    await resolver(c.id, true)
    await envejecerResolucion(c.id)
    const cobrado = (cuando: string) =>
      sql(`update public.business_charges set status = 'settled', settled_at = ${cuando}
            where order_id = '${c.pedido.orderId}';`)
    await cobrado('now()')
    await seConserva(c, 'approved')
    // El control: la protección no vuelve eterna la conservación.
    await cobrado(VENCIDO)
    await seBorra(c, 'approved')
    expect(await cargos(c.pedido)).toBe('refund_charge 33.30 settled')
  })

  it('una comisión por cobrar del mismo pedido no es el dinero del reclamo: no lo retiene', async () => {
    const c = await reclamoAntiguo()
    await resolver(c.id, false)
    await envejecerResolucion(c.id)
    await sql(`insert into public.business_charges (business_id, order_id, charge_type, amount)
               values ('${c.pedido.businessId}', '${c.pedido.orderId}', 'commission', 1.50);`)
    await seBorra(c, 'rejected')
  })
})

describe('resolver y purgar a la vez', () => {
  it('se está aprobando: la purga espera la fila, ve el cargo nuevo y no la toca', async () => {
    const c = await reclamoAntiguo()
    // Con la resolución envejecida a propósito: lo que tiene que verse al despertar es el cargo recién escrito.
    const aprobando = await sesionRetenida(
      `ret-${run}-a`,
      `select public.resolve_fraud_claim('${c.id}', '${adminId}', true, 'nota ${run}');
       update public.fraud_coverage_claims set resolved_at = ${VENCIDO} where id = '${c.id}';`,
    )
    const r = await psql(`select public.fraud_claim_retention_apply('${c.id}');`)
    await aprobando.terminado
    expect(r.ms).toBeGreaterThan(1000)
    expect(r.lineas).toEqual(['not_due'])
    expect(await cargos(c.pedido)).toBe('refund_charge 33.30 pending')
    await seConserva(c, 'approved')
  })

  it('la purga llegó primero: el pendiente no vence, y aprobar después encuentra la evidencia entera', async () => {
    const c = await reclamoAntiguo()
    const purgando = await sesionRetenida(
      `ret-${run}-b`,
      `select public.fraud_claim_retention_apply('${c.id}');`,
    )
    const inicio = Date.now()
    await resolver(c.id, true)
    await purgando.terminado
    expect(Date.now() - inicio).toBeGreaterThan(1000)
    await seConserva(c, 'approved')
  })

  it('la política completa corre mientras se aprueba', async () => {
    const c = await reclamoAntiguo()
    const aprobando = await sesionRetenida(
      `ret-${run}-c`,
      `select public.resolve_fraud_claim('${c.id}', '${adminId}', true, 'nota ${run}');`,
    )
    await purgar()
    await aprobando.terminado
    await seConserva(c, 'approved')
  })
})

describe('liquidaciones de caja: el mismo hueco', () => {
  /** Una liquidación en disputa anterior al corte. */
  async function disputada() {
    const pedido = await pedidoNuevo()
    const id = await sql(`insert into public.cash_settlements
        (business_id, driver_id, settlement_date, total_cash, order_count, status, delivered_amount,
         reported_amount, dispute_note, disputed_at, created_at)
      values ('${pedido.businessId}', '${E2E.DRIVER_ID}', (${VENCIDO})::date, 50, 1, 'disputed', 50, 45,
        'disputa ${run}', ${VENCIDO}, ${VENCIDO}) returning id;`)
    expect(id).toMatch(ID)
    return id
  }
  const notas = (id: string) =>
    sql(`select concat_ws('|', status, coalesce(dispute_note, '∅'), coalesce(resolution_note, '∅'), resolved_amount)
           from public.cash_settlements where id = '${id}';`)
  const RESOLVER = (id: string) =>
    `select public.resolve_cash_settlement(p_id => '${id}', p_resolved_amount => 48,
       p_admin_user_id => '${adminId}', p_note => 'resol ${run}');`

  it('una disputa vieja resuelta ahora conserva sus notas; resuelta hace más del plazo, no', async () => {
    const id = await disputada()
    await sql(RESOLVER(id))
    await purgar()
    expect(await notas(id)).toBe(`resolved|disputa ${run}|resol ${run}|48.00`)
    await sql(`update public.cash_settlements set resolved_at = ${VENCIDO} where id = '${id}';`)
    await purgar()
    expect(await notas(id)).toBe('resolved|∅|∅|48.00')
  })

  it('se está resolviendo mientras corre la purga: conserva sus notas', async () => {
    const id = await disputada()
    const resolviendo = await sesionRetenida(`ret-${run}-d`, RESOLVER(id))
    await purgar()
    await resolviendo.terminado
    await purgar()
    expect(await notas(id)).toBe(`resolved|disputa ${run}|resol ${run}|48.00`)
  })
})

describe('reportes con devolución (0284): el mismo hueco', () => {
  it('devuelto hace más del plazo, pero el negocio aún lo debe: se conserva; cobrado hace tiempo, se borra', async () => {
    const pedido = await pedidoNuevo()
    const ruta = await uploadProofObject(pedido.userId, pedido.orderId, 1)
    rutas.push(ruta)
    const id = await sql(`insert into public.reports
        (type, status, order_id, business_id, description, resolution_note, evidence_url, appeal_status,
         refund_status, refund_amount, refund_proof_path, refund_completed_at, created_at, resolved_at)
      values ('rejected_proof_disputed', 'resolved', '${pedido.orderId}', '${pedido.businessId}', 'relato ${run}',
        'nota ${run}', '${ruta}', 'approved', 'completed', 20, 'retencion-${run}/devolucion.png', ${VENCIDO_REPORTE}, ${VIEJO}, ${VENCIDO_REPORTE})
      returning id;`)
    expect(id).toMatch(ID)
    await sql(`insert into public.business_charges (business_id, order_id, report_id, charge_type, amount, created_at)
      values ('${pedido.businessId}', '${pedido.orderId}', '${id}', 'refund_charge', 20, ${VENCIDO_REPORTE});`)
    const fila = () =>
      sql(`select concat_ws('|', coalesce(description, '∅'), coalesce(resolution_note, '∅'), coalesce(evidence_url, '∅'))
             from public.reports where id = '${id}';`)

    await purgar()
    expect(await fila()).toBe(`relato ${run}|nota ${run}|${ruta}`)
    expect(await existe(ruta)).toBe(true)

    await sql(`update public.business_charges set status = 'settled', settled_at = ${VENCIDO_REPORTE}
                where order_id = '${pedido.orderId}';`)
    await purgar()
    expect(await fila()).toBe('∅|∅|∅')
    expect(await existe(ruta)).toBe(false)
  })
})

/** En una transacción que se deshace: la base compartida no cambia. */
describe('aplicar y revertir la 0314', () => {
  const archivo = (ruta: string) =>
    readFileSync(new URL(`../../../../supabase/${ruta}`, import.meta.url), 'utf8')
  const NOMBRE = '0314_retention_waits_for_open_money'
  const migracion = archivo(`migrations/${NOMBRE}.sql`)
  const rollback = archivo(`rollbacks/${NOMBRE}.rollback.sql`)
  const de0317 = archivo(
    'rollbacks/0317_a_deleted_accounts_proof_waits_for_open_money.rollback.sql',
  )
  /** El cuerpo que dejó la migración anterior, tal cual está en su archivo. */
  const cuerpo = (ruta: string, funcion: string) => {
    const sql = archivo(`migrations/${ruta}.sql`).replace(/\r\n/g, '\n')
    const desde = sql.lastIndexOf(`create or replace function public.${funcion}(`)
    const abre = sql.indexOf('$$', desde) + 2
    return sql.slice(abre, sql.indexOf('$$', abre))
  }
  const ANTES = {
    anonymize_old_cash_settlement_notes: '0285_la_caja_y_los_reclamos_tienen_plazo_de_conservacion',
    retention_fraud_claim_due: '0285_la_caja_y_los_reclamos_tienen_plazo_de_conservacion',
    retention_report_due: '0284_los_datos_tienen_plazo_de_conservacion',
  }
  const FOTO = `select 'fn ' || proname || ' ' || md5(replace(prosrc, E'\\r', '')) || ' ' || coalesce(proacl::text, '')
      from pg_proc where pronamespace = 'public'::regnamespace
       and proname in ('retention_refund_open', ${Object.keys(ANTES)
         .map((f) => `'${f}'`)
         .join(', ')}) order by proname;
    select 'fin';`

  it('revertir devuelve los cuerpos de la 0284 y la 0285; reaplicar deja lo de ahora; repetir no falla', async () => {
    const r = await psql(
      // La 0317 va encima: rehace dos de estas.
      [
        'BEGIN;',
        de0317,
        FOTO,
        rollback,
        rollback,
        FOTO,
        migracion,
        migracion,
        FOTO,
        'ROLLBACK;',
      ].join('\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    const [ahora, revertida, reaplicada] = r.lineas
      .filter((l) => /^(fn |fin$)/.test(l))
      .join('\n')
      .split('fin')
      .map((b) => b.trim().split('\n'))
    expect(ahora).toHaveLength(4)
    expect(reaplicada).toEqual(ahora)
    expect(revertida?.map((l) => l.split(' ').slice(1, 3))).toEqual(
      Object.entries(ANTES).map(([f, ruta]) => [
        f,
        createHash('md5').update(cuerpo(ruta, f)).digest('hex'),
      ]),
    )
    // Los permisos no cambian al revertir.
    const acl = (ls: string[] = []) => ls.map((l) => l.split(' ').slice(3).join(' '))
    expect(new Set(acl(revertida))).toEqual(new Set(acl(ahora)))
  })
})
