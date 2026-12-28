/**
 * H1 (revisión de la versión final): la purga de una cuenta borrada (0269) no se lleva el comprobante de un pedido con
 * dinero abierto (0317).
 *
 * La 0269 lo borraba a los 90 días aunque el negocio todavía debiera la devolución. Aquí corre el caso de uso real contra
 * la base y el Storage locales. Cada cuenta tiene un pedido con dinero, con tres capturas (la que nombra, el intento de antes
 * y una subida que no llegó a registrarse), otro pedido sin nada pendiente y un recibo: solo se quedan las del primero.
 */
import { readFileSync } from 'node:fs'
import {
  purgeDeletedAccountProofs,
  SupabaseProofStorage,
  SupabaseRetentionRepository,
} from '@tindivo/backend/retention'
import { createLogger } from '@tindivo/backend/shared'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  cleanupLedgerWorld,
  type LedgerWorld,
  seedLedgerWorld,
  seedOrder,
} from './helpers/ledger-fixtures'
import { localClient as db } from './helpers/local-db'
import { cleanupPhoneSecurityFixtures } from './helpers/phone-security-fixtures'
import { psql } from './helpers/psql-session'

vi.setConfig({ hookTimeout: 180_000, testTimeout: 90_000 })

const run = crypto.randomUUID().slice(0, 8)
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
)

interface Cuenta {
  id: string
  /** El pedido del dinero, y el comprobante que nombra. */
  pedido: string
  ruta: string
  /** Las demás capturas de ese pedido, que nadie nombra: el intento anterior y una subida sin registrar. */
  suyas: string[]
  otroPedido: string
  /** Lo que se va siempre: la captura del otro pedido y el recibo. */
  sobra: { bucket: string; path: string }[]
}

let world: LedgerWorld
let adminId = ''
const cuentas: Cuenta[] = []

async function sql(consulta: string): Promise<string> {
  const r = await psql(consulta)
  if (r.code !== 0) throw new Error(r.stderr)
  return r.lineas.join('\n')
}

const hace = (dias: number) => `(now() - interval '${dias} days')`

/** `false` solo si Storage dice que el objeto no existe. */
async function existe(ruta: string, bucket = 'payment-proofs'): Promise<boolean> {
  const { data, error } = await db.storage.from(bucket).download(ruta)
  if (!error) return data !== null
  if ((error as { statusCode?: string }).statusCode === '404') return false
  throw new Error(`Storage: ${JSON.stringify(error)}`)
}

/** `dinero` corre antes de borrar la cuenta, que quedó borrada hace `dias`. */
async function cuentaBorrada(
  dias: number,
  dinero?: (c: Cuenta) => Promise<unknown>,
): Promise<Cuenta> {
  const { data, error } = await db.auth.admin.createUser({
    email: `espera-${cuentas.length}-${run}@integration.local`,
    password: 'test-password-12345',
    email_confirm: true,
    user_metadata: { full_name: 'Vecino Espera' },
  })
  if (error) throw new Error(error.message)
  const id = data.user.id
  const pedido = await seedOrder(world)
  const otroPedido = await seedOrder(world)
  const c: Cuenta = {
    id,
    pedido,
    ruta: `${id}/${pedido}/attempt-2-${run}.png`,
    suyas: [`${id}/${pedido}/attempt-1-${run}.png`, `${id}/${pedido}/attempt-2-perdida-${run}.png`],
    otroPedido,
    sobra: [
      { bucket: 'payment-proofs', path: `${id}/${otroPedido}/attempt-1-${run}.png` },
      { bucket: 'receipts', path: `${id}/recibo-${run}.png` },
    ],
  }
  cuentas.push(c)
  const delPedido = [c.ruta, ...c.suyas].map((path) => ({ bucket: 'payment-proofs', path }))
  for (const f of [...delPedido, ...c.sobra]) {
    const subida = await db.storage.from(f.bucket).upload(f.path, PNG, { contentType: 'image/png' })
    if (subida.error) throw new Error(subida.error.message)
  }
  for (const [orden, ruta] of [
    [pedido, c.ruta],
    [otroPedido, c.sobra[0]?.path],
  ]) {
    await sql(`update public.orders set customer_user_id = '${id}', status = 'cancelled',
        cancel_reason = 'proof_rejected_final', cancelled_at = ${hace(300)}, comprobante_prepago_url = '${ruta}'
      where id = '${orden}';`)
  }
  await dinero?.(c)
  const borrada = await db.rpc('delete_customer_account', { p_user_id: id })
  expect(borrada.error).toBeNull()
  expect((borrada.data as { status: string }).status).toBe('deleted')
  await sql(`update public.users set deleted_at = ${hace(dias)} where id = '${id}';`)
  return c
}

/** Una corrida del job de las 04:30. `antesDeBorrar` se cuela entre la lista de archivos y su borrado. */
async function purgar(antesDeBorrar?: () => Promise<unknown>) {
  const storage = new SupabaseProofStorage(() => db)
  const resumen = await purgeDeletedAccountProofs({
    retention: new SupabaseRetentionRepository(() => db),
    storage: {
      remove: async (bucket, rutas) => {
        await antesDeBorrar?.()
        await storage.remove(bucket, rutas)
      },
    },
    logger: createLogger({ module: 'test', sink: { write: () => {} } }),
  })
  expect(resumen.failed).toBe(0)
  return resumen
}

/** Referencia del pedido, evidencia de sus reportes y si la cuenta quedó cerrada. */
const estado = (c: Cuenta) =>
  sql(`select concat_ws('|', coalesce(o.comprobante_prepago_url, '∅'),
         coalesce((select string_agg(coalesce(r.evidence_url, '∅'), ',') from public.reports r where r.order_id = o.id), 'sin reporte'),
         case when u.proofs_purged_at is null then 'en espera' else 'cerrada' end)
       from public.orders o join public.users u on u.id = o.customer_user_id where o.id = '${c.pedido}';`)

async function seQuedanSoloLasSuyas(c: Cuenta, reporte = 'sin reporte') {
  await purgar()
  expect(await estado(c)).toBe(`${c.ruta}|${reporte}|en espera`)
  for (const ruta of [c.ruta, ...c.suyas]) expect(await existe(ruta), ruta).toBe(true)
  for (const f of c.sobra) expect(await existe(f.path, f.bucket), f.path).toBe(false)
  expect(
    await sql(
      `select comprobante_prepago_url is null from public.orders where id = '${c.otroPedido}';`,
    ),
  ).toBe('t')
}
async function seBorraTodo(c: Cuenta, reporte = 'sin reporte') {
  await purgar()
  expect(await estado(c)).toBe(`∅|${reporte}|cerrada`)
  for (const ruta of [c.ruta, ...c.suyas]) expect(await existe(ruta), ruta).toBe(false)
  for (const f of c.sobra) expect(await existe(f.path, f.bucket), f.path).toBe(false)
}

const cargo = (c: Cuenta, tipo = 'refund_charge') =>
  sql(`insert into public.business_charges (business_id, order_id, charge_type, amount, created_at)
       values ('${world.businessId}', '${c.pedido}', '${tipo}', 42, ${hace(300)});`)
const cobrar = (c: Cuenta, dias: number) =>
  sql(`update public.business_charges set status = 'settled', settled_at = ${hace(dias)}
        where order_id = '${c.pedido}';`)
const reportar = (c: Cuenta, tipo: string, evidencia?: string, pedido: string | null = c.pedido) =>
  sql(`insert into public.reports (type, status, order_id, business_id, evidence_url, created_at)
       values ('${tipo}', 'open', ${pedido ? `'${pedido}'` : 'null'}, '${world.businessId}',
         ${evidencia ? `'${evidencia}'` : 'null'}, ${hace(300)});`)
const reclamar = (c: Cuenta) =>
  sql(`insert into public.fraud_coverage_claims (order_id, business_id, amount, reason, created_at)
       values ('${c.pedido}', '${world.businessId}', 42, 'motivo ${run}', ${hace(300)}) returning id;`)

beforeAll(async () => {
  world = await seedLedgerWorld()
  adminId = await sql(`select user_id from public.user_roles where role = 'admin' limit 1;`)
  expect(
    await sql(`select value::text from public.app_settings where key = 'account_deletion';`),
  ).toBe('{"proofRetentionDays": 90}')
})

afterAll(async () => {
  for (const c of cuentas) {
    await db.storage
      .from('payment-proofs')
      .remove([c.ruta, ...c.suyas, `${c.id}/${c.otroPedido}/attempt-1-${run}.png`])
    await db.storage.from('receipts').remove([`${c.id}/recibo-${run}.png`])
  }
  if (world) {
    await sql(`delete from public.fraud_coverage_claims where business_id = '${world.businessId}';
               delete from public.business_charges where business_id = '${world.businessId}';
               delete from public.reports where business_id = '${world.businessId}';`)
    await cleanupLedgerWorld(world)
  }
  for (const { id } of cuentas) {
    await cleanupPhoneSecurityFixtures(db, [id])
    await db.from('users').delete().eq('id', id)
    await db.auth.admin.deleteUser(id)
  }
})

describe('una devolución que el negocio debe', () => {
  it('por cobrar: se quedan todas las capturas de su pedido y solo esas, y otra pasada no cambia nada', async () => {
    const c = await cuentaBorrada(400, cargo)
    const dinero = `select string_agg(to_jsonb(b)::text, '' order by b.id) from public.business_charges b
                     where b.order_id = '${c.pedido}';`
    const antes = await sql(dinero)
    await seQuedanSoloLasSuyas(c)
    const segunda = await purgar()
    expect(segunda.waiting).toBeGreaterThanOrEqual(1)
    await seQuedanSoloLasSuyas(c)
    expect(await sql(dinero)).toBe(antes)
  })

  it('cobrada después de los 90 días: espera otros 90 desde el cobro, se borra y no vuelve', async () => {
    const c = await cuentaBorrada(400, cargo)
    await cobrar(c, 0)
    await seQuedanSoloLasSuyas(c)
    await cobrar(c, 89)
    await seQuedanSoloLasSuyas(c)
    await cobrar(c, 91)
    await seBorraTodo(c)
    // Ya cerrada, ni otra pasada ni un dinero nuevo la reabren.
    await reclamar(c)
    await seBorraTodo(c)
  })

  it('cobrada antes de borrar la cuenta: a los 90 días del borrado se va todo; a los 89, nada', async () => {
    const c = await cuentaBorrada(89, async (x) => {
      await cargo(x)
      await cobrar(x, 120)
    })
    await purgar()
    expect(await estado(c)).toBe(`${c.ruta}|sin reporte|en espera`)
    for (const f of c.sobra) expect(await existe(f.path, f.bucket)).toBe(true)
    await sql(`update public.users set deleted_at = ${hace(91)} where id = '${c.id}';`)
    await seBorraTodo(c)
  })
})

describe('un reclamo o una revisión', () => {
  it('el reclamo del negocio: pendiente y recién rechazado se queda; a los 90 días de cerrado, se borra', async () => {
    const c = await cuentaBorrada(400)
    const id = await reclamar(c)
    await seQuedanSoloLasSuyas(c)
    const { error } = await db.rpc('resolve_fraud_claim', {
      p_claim_id: id,
      p_resolver: adminId,
      p_approve: false,
      p_note: 'no procede',
    })
    expect(error).toBeNull()
    await seQuedanSoloLasSuyas(c)
    await sql(
      `update public.fraud_coverage_claims set resolved_at = ${hace(91)} where id = '${id}';`,
    )
    await seBorraTodo(c)
  })

  it('la revisión que se abre sola tras un rechazo: conserva también su evidencia hasta que se cierra', async () => {
    const c = await cuentaBorrada(400)
    const { error } = await db.rpc('create_fallback_appeal_review', { p_order_id: c.pedido })
    expect(error).toBeNull()
    await seQuedanSoloLasSuyas(c, c.ruta)
  })

  it('una revisión cerrada hace 91 días: se borran el archivo y las dos referencias', async () => {
    const c = await cuentaBorrada(400, (x) =>
      sql(`insert into public.reports (type, status, order_id, business_id, customer_user_id, evidence_url, created_at, resolved_at)
           values ('prepay_refund_review', 'resolved', '${x.pedido}', '${world.businessId}', '${x.id}', '${x.ruta}',
             ${hace(300)}, ${hace(91)});`),
    )
    await seBorraTodo(c, '∅')
  })

  it('un reclamo que se abre mientras se borran los archivos no deja una referencia a un archivo que ya no está', async () => {
    const c = await cuentaBorrada(400)
    let abierto = false
    await purgar(async () => {
      if (!abierto) await reclamar(c)
      abierto = true
    })
    expect(abierto).toBe(true)
    expect(await existe(c.ruta)).toBe(false)
    expect(await estado(c)).toBe('∅|sin reporte|cerrada')
  })
})

describe('qué reportes son una devolución o un reclamo', () => {
  const NO_SON = ['no_show', 'strike_reactivation']

  it.each(
    NO_SON,
  )('%s abierto: no retiene nada, ni la captura que él mismo nombra', async (tipo) => {
    const c = await cuentaBorrada(400, (x) => reportar(x, tipo, x.ruta))
    await seBorraTodo(c, '∅')
  })

  it('una falta abierta con la devolución por cobrar: la retiene la devolución', async () => {
    const c = await cuentaBorrada(400, async (x) => {
      await reportar(x, 'no_show')
      await cargo(x)
    })
    await seQuedanSoloLasSuyas(c, '∅')
  })

  it('cualquier otro tipo, también uno que se añada mañana, retiene', async () => {
    const tipos = (await sql('select unnest(enum_range(null::public.report_type));')).split('\n')
    expect(tipos).toEqual(expect.arrayContaining(NO_SON))
    for (const tipo of tipos.filter((t) => !NO_SON.includes(t))) {
      const c = await cuentaBorrada(400)
      await reportar(c, tipo)
      await seQuedanSoloLasSuyas(c, '∅')
    }
  })
})

describe('una evidencia cuyo reporte ya no tiene pedido', () => {
  it('retiene ese archivo, y solo ese, con los mismos tipos: ni la falta ni la reactivación', async () => {
    const tipos = (await sql('select unnest(enum_range(null::public.report_type));')).split('\n')
    const casos: { tipo: string; c: Cuenta }[] = []
    for (const tipo of tipos) {
      const c = await cuentaBorrada(400)
      await reportar(c, tipo, c.suyas[0], null)
      casos.push({ tipo, c })
    }
    await purgar()
    for (const { tipo, c } of casos) {
      const retiene = !['no_show', 'strike_reactivation'].includes(tipo)
      expect(await existe(c.suyas[0] ?? ''), tipo).toBe(retiene)
      expect(await existe(c.ruta), tipo).toBe(false)
      expect(await existe(c.suyas[1] ?? ''), tipo).toBe(false)
      expect(await estado(c), tipo).toBe(`∅|sin reporte|${retiene ? 'en espera' : 'cerrada'}`)
    }
  })
})

describe('la consulta mensual de la guía', () => {
  const guia = readFileSync(
    new URL('../../../../Docs/operacion/retencion-de-datos.md', import.meta.url),
    'utf8',
  )
  const consulta =
    /\*\*Comprobantes en espera[\s\S]*?```sql\r?\n([\s\S]*?)```/.exec(guia)?.[1] ?? ''

  it('da una fila por captura en espera, también las que nadie nombra y la de un reporte sin pedido', async () => {
    const debe = await cuentaBorrada(400, cargo)
    const suelta = await cuentaBorrada(400)
    const evidencia = suelta.suyas[0] ?? ''
    await reportar(suelta, 'prepay_refund_review', evidencia, null)
    const nada = await cuentaBorrada(400)
    const reciente = await cuentaBorrada(30, cargo)
    await purgar()
    expect(await existe(evidencia)).toBe(true)
    const filas = (await sql(consulta)).split('\n')
    const de = (c: Cuenta) => filas.filter((f) => f.includes(c.id))
    const corto = await sql(`select short_id from public.orders where id = '${debe.pedido}';`)
    expect(de(debe)).toHaveLength(3)
    for (const ruta of [debe.ruta, ...debe.suyas]) {
      const fila = de(debe).find((f) => f.includes(ruta))
      expect(fila, ruta).toContain(corto)
      expect(fila, ruta).toContain('S/ 42 pending')
    }
    expect(de(suelta)).toHaveLength(1)
    expect(de(suelta)[0]).toContain(evidencia)
    expect(de(suelta)[0]).toContain('prepay_refund_review open')
    expect(de(nada)).toEqual([])
    expect(de(reciente)).toEqual([])
  })
})

describe('sin dinero abierto', () => {
  it('nada pendiente, o solo una comisión por cobrar: se borra a los 90 días, como siempre', async () => {
    const limpia = await cuentaBorrada(91)
    const comision = await cuentaBorrada(91, (x) => cargo(x, 'commission'))
    await seBorraTodo(limpia)
    await seBorraTodo(comision)
  })

  it('sin un plazo válido no se lista ni se borra nada', async () => {
    const c = await cuentaBorrada(400)
    await sql(`update public.app_settings set value = '{}' where key = 'account_deletion';`)
    try {
      const { data } = await db.rpc('list_user_proof_objects', { p_user_id: c.id })
      expect(data).toEqual([])
      await purgar()
      expect(await existe(c.ruta)).toBe(true)
    } finally {
      await sql(
        `update public.app_settings set value = '{"proofRetentionDays": 90}' where key = 'account_deletion';`,
      )
    }
    await seBorraTodo(c)
  })
})

/** En una transacción que se deshace: la base compartida no cambia. */
describe('aplicar y revertir la 0317', () => {
  const NOMBRE = '0317_a_deleted_accounts_proof_waits_for_open_money'
  const archivo = (ruta: string) =>
    readFileSync(new URL(`../../../../supabase/${ruta}`, import.meta.url), 'utf8')
  const migracion = archivo(`migrations/${NOMBRE}.sql`)
  const rollback = archivo(`rollbacks/${NOMBRE}.rollback.sql`)
  const TOCADAS = `'finish_proof_purge', 'list_user_proof_objects', 'proof_purge_kept', 'retention_fraud_claim_due',
    'retention_fraud_claim_open', 'retention_order_money_open', 'retention_report_due', 'retention_report_open'`
  const FOTO = `select 'fn ' || proname || ' ' || md5(replace(pg_get_functiondef(oid), E'\\r', '')) || ' ' || proacl::text
      from pg_proc where pronamespace = 'public'::regnamespace and proname in (${TOCADAS}) order by proname;
    select 'fin';`
  /** Los bloques de una foto, uno por cada `fin`. */
  const fotos = (lineas: string[]) =>
    lineas
      .filter((l) => /^(fn |fin$)/.test(l))
      .join('\n')
      .split(/^fin$/m)
      .map((b) => b.trim())

  it('revertir deja las funciones de la 0269 y la 0314, reaplicar las de ahora, y repetir no falla', async () => {
    const r = await psql(
      [
        ...['BEGIN;', FOTO, rollback, rollback, FOTO],
        // Lo que dejan sus migraciones, para comparar con lo que repone el rollback.
        ...[
          archivo('migrations/0314_retention_waits_for_open_money.sql'),
          archivo(
            'migrations/0269_los_comprobantes_de_una_cuenta_borrada_se_purgan_a_los_90_dias.sql',
          ),
        ],
        ...[FOTO, migracion, migracion, FOTO, 'ROLLBACK;'],
      ].join('\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    const [ahora, revertida, original, reaplicada] = fotos(r.lineas)
    expect(ahora?.split('\n')).toHaveLength(8)
    expect(revertida?.split('\n')).toHaveLength(4)
    expect(revertida).toBe(original)
    expect(reaplicada).toBe(ahora)
  })

  it('la purga por plazo responde igual que con la 0314, en todas las combinaciones', async () => {
    const fecha = (columna: string) =>
      `unnest(array[null, now() - interval '3 years', now()]::timestamptz[]) ${columna}`
    const RESPUESTAS = `select 'fn ' || md5(string_agg(coalesce(d::text, 'nulo'), ',' order by clave)) || ' '
          || count(*) filter (where d) || ' ' || count(*) from (
        select row(s, a, f, t, res, dev, ped, corte)::text as clave, public.retention_report_due(jsonb_populate_record(
            null::public.reports, jsonb_build_object('status', s, 'appeal_status', a, 'refund_status', f, 'description', t,
              'created_at', now() - interval '4 years', 'resolved_at', res, 'refund_completed_at', dev,
              'order_id', ped)), corte) as d
          from unnest(enum_range(null::public.report_status)) s, unnest(array[null, 'pending', 'in_review', 'approved', 'rejected']) a,
               unnest(array[null, 'pending', 'completed']) f, unnest(array[null, 'texto']) t, ${fecha('res')}, ${fecha('dev')},
               unnest(array[null, (select order_id from public.business_charges where charge_type = 'refund_charge' and status = 'pending' limit 1)]) ped,
               unnest(array[null, now() - interval '2 years']::timestamptz[]) corte
        union all
        select row(s, t, res, corte)::text, public.retention_fraud_claim_due(jsonb_populate_record(
            null::public.fraud_coverage_claims, jsonb_build_object('status', s, 'reason', t,
              'created_at', now() - interval '4 years', 'resolved_at', res)), corte)
          from unnest(enum_range(null::public.fraud_claim_status)) s, unnest(array['Dato eliminado', 'texto']) t, ${fecha('res')},
               unnest(array[null, now() - interval '2 years']::timestamptz[]) corte) x;
      select 'fin';`
    const r = await psql(['BEGIN;', RESPUESTAS, rollback, RESPUESTAS, 'ROLLBACK;'].join('\n'))
    expect(r.code, r.stderr).toBe(0)
    const [ahora, conLa0314] = fotos(r.lineas)
    expect(ahora).toBe(conLa0314)
    // Que la comparación no sea de puros «no».
    expect(Number(ahora?.split(' ')[2])).toBeGreaterThan(20)
    // Con y sin una devolución por cobrar: la primera prueba dejó una.
    expect(
      await sql(
        `select count(*) > 0 from public.business_charges where charge_type = 'refund_charge' and status = 'pending';`,
      ),
    ).toBe('t')
  })
})
