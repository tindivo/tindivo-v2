/**
 * Migración 0269 + módulo `retention` (D-44, OPS-2): los comprobantes de una cuenta borrada se
 * purgan a los 90 días. Contra la base y el Storage LOCALES, con el caso de uso real.
 *
 *  · 91 días: el archivo ya no existe en Storage, las referencias están a NULL y la cuenta
 *    queda marcada. 89 días: no se toca nada.
 *  · Lo de otros clientes (vivo, borrado sin vencer, y carpetas con un prefijo común) sigue.
 *  · Segunda corrida: no hace nada. `finish_proof_purge` aborta si quedan objetos o no venció.
 *  · Sin la clave `account_deletion` en `app_settings`, nada se purga (falla cerrada).
 *  · Permisos de las tres funciones. Ningún importe, estado ni cargo cambia.
 */
import { execFileSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import {
  purgeDeletedAccountProofs,
  SupabaseProofStorage,
  SupabaseRetentionRepository,
} from '@tindivo/backend/retention'
import { createLogger, type LogLevel } from '@tindivo/backend/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  cleanupLedgerWorld,
  type LedgerWorld,
  seedLedgerWorld,
  seedOrder,
} from './helpers/ledger-fixtures'
import { localClient as db } from './helpers/local-db'
import { cleanupPhoneSecurityFixtures } from './helpers/phone-security-fixtures'

const CONTAINER = 'supabase_db_zpnipajgwfthxhdtzhly'
const CLAVE = 'test-password-12345'
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
)

interface RpcResult {
  data: unknown
  error: { message: string; code?: string } | null
}
const rpc = (name: string, args: Record<string, unknown>): PromiseLike<RpcResult> =>
  (db as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<RpcResult> }).rpc(
    name,
    args,
  )

/** SQL contra la base local por stdin (los acentos no se corrompen). */
function sql(query: string): string {
  return execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'],
    { input: query, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim()
}

interface Cliente {
  id: string
  orderId: string
  /** Ruta del comprobante que referencia su pedido. */
  proof: string
  /** Todos sus archivos: bucket y ruta. */
  files: { bucket: string; path: string }[]
}

let world: LedgerWorld
const creados: string[] = []
const masaFiles: string[] = []
const HACE_100_DIAS = new Date(Date.now() - 100 * 86_400_000).toISOString()
const runId = crypto.randomUUID().slice(0, 8)
const prepared = new Map<string, Cliente>()

/** Sube un archivo; si Storage lo rechaza, el test falla (nunca se da por subido sin comprobarlo). */
async function subir(bucket: string, path: string): Promise<true> {
  const { error } = await db.storage.from(bucket).upload(path, PNG, { contentType: 'image/png' })
  if (error) throw new Error(`subir ${bucket}/${path} falló: ${error.message}`)
  return true
}

/**
 * ¿Existe el objeto? `false` solo con la respuesta contractual de Storage local para un objeto
 * inexistente (`statusCode` 404, «Object not found»); 401, 403, 5xx o un fallo de transporte
 * hacen fallar el test en vez de parecer una ausencia.
 */
async function existe(bucket: string, path: string): Promise<boolean> {
  const { data, error } = await db.storage.from(bucket).download(path)
  if (!error) return data !== null
  const e = error as { statusCode?: string; message?: string }
  if (e.statusCode === '404' && e.message === 'Object not found') return false
  throw new Error(
    `Storage respondió algo que no es «no existe» para ${bucket}/${path}: ${JSON.stringify(error)}`,
  )
}

/** Cliente con un pedido cancelado que referencia su comprobante, y los archivos subidos. */
async function crearCliente(etiqueta: string, withReceipt = false): Promise<Cliente> {
  const { data, error } = await db.auth.admin.createUser({
    email: `purga-${etiqueta}-${runId}@integration.local`,
    password: CLAVE,
    email_confirm: true,
    user_metadata: { full_name: `Vecino Purga ${etiqueta}` },
  })
  if (error) throw new Error(`crear el cliente falló: ${error.message}`)
  const id = data.user.id
  creados.push(id)

  const orderId = await seedOrder(world)
  const proof = `${id}/${orderId}/attempt-1-${runId}.png`
  const extra = `${id}/${orderId}/attempt-2-${runId}.png`
  const upd = await db
    .from('orders')
    .update({
      customer_user_id: id,
      status: 'cancelled',
      cancel_reason: 'proof_rejected_final',
      cancelled_at: new Date().toISOString(),
      comprobante_prepago_url: proof,
    })
    .eq('id', orderId)
  if (upd.error) throw new Error(`preparar el pedido falló: ${upd.error.message}`)

  const files = [
    { bucket: 'payment-proofs', path: proof },
    { bucket: 'payment-proofs', path: extra },
  ]
  if (withReceipt) {
    const receipt = `${id}/recibo-${runId}.png`
    await subir('receipts', receipt)
    files.push({ bucket: 'receipts', path: receipt })
  }
  for (const f of files.filter((x) => x.bucket === 'payment-proofs')) {
    await subir(f.bucket, f.path)
  }
  // Presencia previa: la ausencia de después solo vale si antes estaban.
  for (const f of files) expect(await existe(f.bucket, f.path), `${f.bucket}/${f.path}`).toBe(true)
  const cliente = { id, orderId, proof, files }
  prepared.set(etiqueta, cliente)
  return cliente
}

async function borrarCuenta(c: Cliente): Promise<void> {
  const { data, error } = await rpc('delete_customer_account', { p_user_id: c.id })
  if (error) throw new Error(`borrar la cuenta falló: ${error.message}`)
  expect((data as { status: string }).status).toBe('deleted')
}

const envejecer = (c: Cliente, dias: number): void => {
  sql(`update public.users set deleted_at = now() - interval '${dias} days' where id = '${c.id}';`)
}

const referencia = async (orderId: string): Promise<string | null> => {
  const { data, error } = await db
    .from('orders')
    .select('comprobante_prepago_url')
    .eq('id', orderId)
    .single()
  if (error) throw new Error(error.message)
  return data.comprobante_prepago_url
}

const purgada = (c: Cliente): string =>
  sql(`select coalesce(proofs_purged_at::text, 'null') from public.users where id = '${c.id}';`)

const evidencia = (reportId: string): string =>
  sql(`select coalesce(evidence_url, 'null') from public.reports where id = '${reportId}';`)

function correr() {
  const lines: string[] = []
  const logger = createLogger({
    module: 'test',
    sink: { write: (_l: LogLevel, line: string) => void lines.push(line) },
  })
  const summary = purgeDeletedAccountProofs({
    retention: new SupabaseRetentionRepository(() => db),
    storage: new SupabaseProofStorage(() => db),
    logger,
  })
  return { summary, lines }
}

/** Importes, estados y cargos de todo el mundo de fixture, para comparar antes y después. */
function fotoDelDinero(): string {
  const ids = world.orderIds.map((id) => `'${id}'`).join(',')
  return sql(`
    select coalesce(jsonb_agg(to_jsonb(o) - 'comprobante_prepago_url' - 'updated_at' order by o.id), '[]')::text
      from public.orders o where o.id in (${ids});
    select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]')::text
      from public.business_charges c where c.business_id = '${world.businessId}';
    select balance_due::text from public.businesses where id = '${world.businessId}';`)
}

let a: Cliente
let b: Cliente
let c: Cliente
let e: Cliente
let reportA: string
let reportB: string
let decoyPrefijo: string
let decoyIgual: string
let dineroAntes: string
let settingOriginal: string

beforeAll(async () => {
  world = await seedLedgerWorld()
  a = await crearCliente('a', true)
  b = await crearCliente('b', true)
  c = await crearCliente('c')
  e = await crearCliente('e')

  // Carpetas ajenas con un prefijo común con el id de A: no son suyas.
  decoyPrefijo = `${a.id.slice(0, 8)}/decoy-${runId}.png`
  decoyIgual = `${a.id}-otro/decoy-${runId}.png`
  await subir('payment-proofs', decoyPrefijo)
  await subir('payment-proofs', decoyIgual)
  expect(await existe('payment-proofs', decoyPrefijo)).toBe(true)
  expect(await existe('payment-proofs', decoyIgual)).toBe(true)

  await borrarCuenta(a)
  await borrarCuenta(c)
  await borrarCuenta(e)

  // Apelaciones: la de A apunta a su carpeta (así las crea `create_appeal_report`); la de B, a la suya.
  const mk = async (cl: Cliente) => {
    const { data, error } = await db
      .from('reports')
      .insert({
        type: 'rejected_proof_disputed',
        status: 'resolved',
        appeal_status: 'rejected',
        // Cerrado antes de borrar la cuenta: uno reciente haría esperar a su comprobante (0317).
        created_at: HACE_100_DIAS,
        order_id: cl.orderId,
        customer_user_id: cl.id,
        evidence_url: cl.proof,
      })
      .select('id')
      .single()
    if (error) throw new Error(`crear el reporte falló: ${error.message}`)
    return data.id
  }
  reportA = await mk(a)
  reportB = await mk(b)

  settingOriginal = sql(
    `select value::text from public.app_settings where key = 'account_deletion';`,
  )
  dineroAntes = fotoDelDinero()
})

afterAll(async () => {
  sql(
    `insert into public.app_settings (key, value) values ('account_deletion', '{"proofRetentionDays": 90}')
     on conflict (key) do nothing;`,
  )
  const todos = [...prepared.values()]
  for (const cl of todos) {
    await db.storage.from('payment-proofs').remove(cl.files.map((f) => f.path))
    await db.storage.from('receipts').remove(cl.files.map((f) => f.path))
  }
  await db.storage.from('payment-proofs').remove([decoyPrefijo, decoyIgual, ...masaFiles])
  if (world) {
    await db.from('reports').delete().in('order_id', world.orderIds)
    await cleanupLedgerWorld(world)
  }
  for (const id of creados) {
    // 0278: una cuenta borrada deja su historia del número.
    await cleanupPhoneSecurityFixtures(db, [id])
    await db.from('users').delete().eq('id', id)
    await db.auth.admin.deleteUser(id)
  }
})

describe('purga de comprobantes de cuentas borradas (0269)', () => {
  it('antes de purgar, los archivos de A y B existen en los dos buckets', async () => {
    for (const cl of [a, b]) {
      expect(cl.files.map((x) => x.bucket).sort()).toEqual([
        'payment-proofs',
        'payment-proofs',
        'receipts',
      ])
      for (const x of cl.files) expect(await existe(x.bucket, x.path)).toBe(true)
    }
  })

  it('la clave de ajustes sembrada es 90 días', () => {
    expect(JSON.parse(settingOriginal)).toEqual({ proofRetentionDays: 90 })
  })

  it('a los 89 días no se toca nada', async () => {
    envejecer(a, 89)
    envejecer(c, 10)
    const due = await rpc('list_proof_purge_due', { p_limit: 100 })
    expect((due.data as { user_id: string }[]).map((r) => r.user_id)).not.toContain(a.id)

    const { summary } = correr()
    expect((await summary).failed).toBe(0)
    for (const f of a.files) expect(await existe(f.bucket, f.path)).toBe(true)
    expect(await referencia(a.orderId)).toBe(a.proof)
    expect(evidencia(reportA)).toBe(a.proof)
    expect(purgada(a)).toBe('null')
  })

  it('finish_proof_purge dice not_due si no venció o la cuenta no está borrada', async () => {
    const aun = await rpc('finish_proof_purge', { p_user_id: a.id })
    expect(aun.error?.code).toBe('P0001')
    expect(aun.error?.message).toBe('not_due')
    const viva = await rpc('finish_proof_purge', { p_user_id: b.id })
    expect(viva.error?.message).toBe('not_due')
    expect(purgada(a)).toBe('null')
    expect(purgada(b)).toBe('null')
  })

  it('finish_proof_purge aborta si quedan objetos en Storage (cuenta vencida)', async () => {
    envejecer(e, 91)
    const r = await rpc('finish_proof_purge', { p_user_id: e.id })
    expect(r.error?.code).toBe('P0001')
    expect(r.error?.message).toBe('proof_objects_remain')
    expect(await referencia(e.orderId)).toBe(e.proof)
    expect(purgada(e)).toBe('null')
  })

  it('sin la clave account_deletion no se purga nada (falla cerrada)', async () => {
    sql(`delete from public.app_settings where key = 'account_deletion';`)
    try {
      envejecer(a, 91)
      const due = await rpc('list_proof_purge_due', { p_limit: 100 })
      expect(due.data).toEqual([])
      const { summary } = correr()
      expect(await summary).toMatchObject({ accounts: 0, objects: 0, rows: 0 })
      for (const f of a.files) expect(await existe(f.bucket, f.path)).toBe(true)
      expect(await referencia(a.orderId)).toBe(a.proof)
      const fin = await rpc('finish_proof_purge', { p_user_id: a.id })
      expect(fin.error?.message).toBe('not_due')
    } finally {
      sql(
        `insert into public.app_settings (key, value) values ('account_deletion', '${settingOriginal}'::jsonb)
         on conflict (key) do nothing;`,
      )
    }
  })

  it('un valor que no es un entero >= 1 tampoco purga', async () => {
    for (const malo of ['0', '-5', '1.5', '"90"', 'null', '{}']) {
      sql(
        `update public.app_settings set value = jsonb_build_object('proofRetentionDays', '${malo}'::jsonb)
          where key = 'account_deletion';`,
      )
      const due = await rpc('list_proof_purge_due', { p_limit: 100 })
      expect(due.data, `valor ${malo}`).toEqual([])
    }
    sql(
      `update public.app_settings set value = '${settingOriginal}'::jsonb where key = 'account_deletion';`,
    )
  })

  it('a los 91 días borra los archivos y las referencias, y deja lo ajeno', async () => {
    envejecer(a, 91)
    const { summary, lines } = correr()
    const result = await summary
    expect(result.failed).toBe(0)
    expect(result.accounts).toBeGreaterThanOrEqual(2) // A y E
    expect(result.objects).toBeGreaterThanOrEqual(a.files.length + e.files.length)

    // Los archivos de A ya no existen en Storage (ni payment-proofs ni receipts).
    for (const f of a.files) expect(await existe(f.bucket, f.path)).toBe(false)
    expect(
      sql(
        `select count(*) from storage.objects where bucket_id in ('payment-proofs','receipts')
          and (storage.foldername(name))[1] = '${a.id}';`,
      ),
    ).toBe('0')

    // Referencias a NULL y cuenta marcada.
    expect(await referencia(a.orderId)).toBeNull()
    expect(evidencia(reportA)).toBe('null')
    expect(purgada(a)).not.toBe('null')

    // Otros clientes: el vivo, el borrado sin vencer y las carpetas con prefijo común.
    for (const otro of [b, c]) {
      for (const f of otro.files) expect(await existe(f.bucket, f.path)).toBe(true)
      expect(await referencia(otro.orderId)).toBe(otro.proof)
      expect(purgada(otro)).toBe('null')
    }
    expect(evidencia(reportB)).toBe(b.proof)
    expect(await existe('payment-proofs', decoyPrefijo)).toBe(true)
    expect(await existe('payment-proofs', decoyIgual)).toBe(true)

    // El log no lleva ids ni rutas.
    const log = lines.join('\n')
    expect(log).not.toContain(a.id)
    expect(log).not.toContain('attempt-')
  })

  it('E (vencida con archivos) también quedó purgada', async () => {
    for (const f of e.files) expect(await existe(f.bucket, f.path)).toBe(false)
    expect(await referencia(e.orderId)).toBeNull()
    expect(purgada(e)).not.toBe('null')
  })

  it('la segunda corrida no hace nada y finish_proof_purge es idempotente', async () => {
    const { summary } = correr()
    expect(await summary).toEqual({ accounts: 0, objects: 0, rows: 0, waiting: 0, failed: 0 })
    const fin = await rpc('finish_proof_purge', { p_user_id: a.id })
    expect(fin.error).toBeNull()
    expect(fin.data).toEqual({ status: 'already_purged', orders: 0, reports: 0 })
  })

  it('ningún importe, estado ni cargo cambió', () => {
    expect(fotoDelDinero()).toBe(dineroAntes)
  })

  it('las cuatro funciones son SECURITY DEFINER, con search_path vacío y solo service_role', () => {
    const filas = sql(`
      select p.proname || '|' || p.prosecdef || '|' || (p.proconfig = array['search_path=""']) || '|' ||
             has_function_privilege('anon', p.oid, 'execute') || '|' ||
             has_function_privilege('authenticated', p.oid, 'execute') || '|' ||
             has_function_privilege('public', p.oid, 'execute') || '|' ||
             has_function_privilege('service_role', p.oid, 'execute')
        from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'public'
         and p.proname in ('list_proof_purge_due', 'list_user_proof_objects', 'finish_proof_purge',
           'proof_purge_precheck')
       order by p.proname;`).split('\n')
    expect(filas).toEqual([
      'finish_proof_purge|true|true|false|false|false|true',
      'list_proof_purge_due|true|true|false|false|false|true',
      'list_user_proof_objects|true|true|false|false|false|true',
      'proof_purge_precheck|true|true|false|false|false|true',
    ])
  })

  it('el comprobante de un pedido de una cuenta viva sigue siendo inmutable', async () => {
    const r = await db.from('orders').update({ comprobante_prepago_url: null }).eq('id', b.orderId)
    expect(r.error?.code).toBe('P0001')
    expect(await referencia(b.orderId)).toBe(b.proof)
  })
})

describe('CAX-001 · solo se anulan las referencias canónicas y propias', () => {
  it('con una referencia ajena o una URL completa aborta sin tocar nada y la cuenta queda pendiente', async () => {
    const f = await crearCliente('f')
    // Otros dos pedidos del mismo cliente: uno apunta a la carpeta de otro y otro es una URL completa.
    const ajena = `${b.id}/${b.orderId}/attempt-9-${runId}.png`
    const url = `https://ejemplo.invalid/storage/v1/object/payment-proofs/${f.id}/x.png`
    const refs: string[] = []
    for (const ref of [ajena, url]) {
      const orderId = await seedOrder(world)
      const upd = await db
        .from('orders')
        .update({
          customer_user_id: f.id,
          status: 'cancelled',
          cancel_reason: 'proof_rejected_final',
          cancelled_at: new Date().toISOString(),
          comprobante_prepago_url: ref,
        })
        .eq('id', orderId)
      if (upd.error) throw new Error(upd.error.message)
      refs.push(orderId)
    }
    await borrarCuenta(f)
    envejecer(f, 91)

    // El precheck lo ve antes de tocar Storage; finish conserva su propia comprobación.
    expect((await rpc('proof_purge_precheck', { p_user_id: f.id })).data).toBe('non_canonical_refs')
    expect((await rpc('proof_purge_precheck', { p_user_id: b.id })).data).toBe('not_due')
    expect((await rpc('proof_purge_precheck', { p_user_id: crypto.randomUUID() })).data).toBe(
      'user_not_found',
    )
    const r = await rpc('finish_proof_purge', { p_user_id: f.id })
    expect(r.error?.code).toBe('P0001')
    expect(r.error?.message).toBe('non_canonical_refs')
    // Nada se anuló, ni siquiera la canónica propia; la marca no se puso.
    expect(await referencia(f.orderId)).toBe(f.proof)
    expect(await referencia(refs[0] as string)).toBe(ajena)
    expect(await referencia(refs[1] as string)).toBe(url)
    expect(purgada(f)).toBe('null')

    // El caso de uso lo registra (solo el tipo) y la cuenta sigue pendiente.
    const { summary, lines } = correr()
    const result = await summary
    expect(result.failed).toBeGreaterThanOrEqual(1)
    expect(purgada(f)).toBe('null')
    expect(lines.join('\n')).toContain('non_canonical_refs')
    expect(lines.join('\n')).not.toContain(f.id)
    // El precheck abortó antes de tocar Storage: los archivos canónicos siguen ahí.
    for (const x of f.files) expect(await existe(x.bucket, x.path), x.path).toBe(true)

    // Una persona resuelve las referencias raras: la siguiente corrida cierra la cuenta.
    sql(`begin;
      select set_config('tindivo.deleting_account', '${f.id}', true);
      update public.orders set comprobante_prepago_url = null
       where customer_user_id = '${f.id}' and comprobante_prepago_url is not null;
      commit;`)
    expect((await correr().summary).failed).toBe(0)
    for (const x of f.files) expect(await existe(x.bucket, x.path), x.path).toBe(false)
    expect(purgada(f)).not.toBe('null')
  })

  it('las referencias canónicas y propias de un cliente normal sí se anulan (caso normal)', async () => {
    expect(await referencia(a.orderId)).toBeNull()
    expect(purgada(a)).not.toBe('null')
  })
})

describe('CAX-001 · el id solo, sin barra, no es una referencia canónica', () => {
  // Una referencia igual al id del cliente nombraría un archivo en la RAÍZ del bucket, que el
  // selector por carpeta no ve: anularla dejaría ese archivo en Storage sin que nada lo señale.
  const casos = [
    { donde: 'pedido', clave: 'g' },
    { donde: 'reporte', clave: 'h' },
  ] as const

  for (const { donde, clave } of casos) {
    it(`con un ${donde} que apunta al id sin barra y un archivo en la raíz, nada se toca`, async () => {
      const c = await crearCliente(clave)
      const raiz = c.id
      await subir('payment-proofs', raiz)
      try {
        let orderId: string | null = null
        let reportId: string | null = null
        if (donde === 'pedido') {
          orderId = await seedOrder(world)
          const upd = await db
            .from('orders')
            .update({
              customer_user_id: c.id,
              status: 'cancelled',
              cancel_reason: 'proof_rejected_final',
              cancelled_at: new Date().toISOString(),
              comprobante_prepago_url: raiz,
            })
            .eq('id', orderId)
          if (upd.error) throw new Error(upd.error.message)
        } else {
          const { data, error } = await db
            .from('reports')
            .insert({
              type: 'rejected_proof_disputed',
              status: 'resolved',
              appeal_status: 'rejected',
              // Cerrado antes de borrar la cuenta: uno reciente haría esperar a su comprobante (0317).
              created_at: HACE_100_DIAS,
              order_id: c.orderId,
              customer_user_id: c.id,
              evidence_url: raiz,
            })
            .select('id')
            .single()
          if (error) throw new Error(error.message)
          reportId = data.id
        }
        await borrarCuenta(c)
        envejecer(c, 91)

        expect((await rpc('proof_purge_precheck', { p_user_id: c.id })).data).toBe(
          'non_canonical_refs',
        )
        const fin = await rpc('finish_proof_purge', { p_user_id: c.id })
        expect(fin.error?.code).toBe('P0001')
        expect(fin.error?.message).toBe('non_canonical_refs')

        const { summary, lines } = correr()
        expect((await summary).failed).toBeGreaterThanOrEqual(1)
        expect(lines.join('\n')).toContain('non_canonical_refs')
        expect(lines.join('\n')).not.toContain(c.id)

        // Archivos (el de la raíz y los canónicos), referencias y marca, intactos.
        expect(await existe('payment-proofs', raiz)).toBe(true)
        for (const x of c.files) expect(await existe(x.bucket, x.path), x.path).toBe(true)
        expect(await referencia(c.orderId)).toBe(c.proof)
        if (orderId) expect(await referencia(orderId)).toBe(raiz)
        if (reportId) expect(evidencia(reportId)).toBe(raiz)
        expect(purgada(c)).toBe('null')

        // Una persona resuelve la referencia rara: la corrida siguiente cierra la cuenta.
        sql(`begin;
          select set_config('tindivo.deleting_account', '${c.id}', true);
          update public.orders set comprobante_prepago_url = null
           where customer_user_id = '${c.id}' and comprobante_prepago_url = '${raiz}';
          update public.reports set evidence_url = null
           where customer_user_id = '${c.id}' and evidence_url = '${raiz}';
          commit;`)
        expect((await correr().summary).failed).toBe(0)
        expect(purgada(c)).not.toBe('null')
      } finally {
        await db.storage.from('payment-proofs').remove([raiz])
      }
    })
  }
})

describe('CAX-002 · las cuentas que siempre fallan no tapan a las de atrás', () => {
  it('con 101 cuentas vencidas y las 100 primeras fallando, la 101 se purga en la misma corrida', async () => {
    const N = 101
    const ids: string[] = []
    for (let from = 0; from < N; from += 10) {
      const lote = await Promise.all(
        Array.from({ length: Math.min(10, N - from) }, async (_, k) => {
          const { data, error } = await db.auth.admin.createUser({
            email: `purga-masa-${from + k}-${runId}@integration.local`,
            password: CLAVE,
            email_confirm: true,
          })
          if (error) throw new Error(`crear el cliente falló: ${error.message}`)
          creados.push(data.user.id)
          const path = `${data.user.id}/masa-${runId}.png`
          await subir('payment-proofs', path)
          masaFiles.push(path)
          const { error: derr } = await rpc('delete_customer_account', { p_user_id: data.user.id })
          if (derr) throw new Error(`borrar la cuenta falló: ${derr.message}`)
          return data.user.id
        }),
      )
      ids.push(...lote)
    }
    // Orden estable por `deleted_at`: antes que cualquier otra cuenta vencida, con la 0 la más antigua.
    sql(
      ids
        .map(
          (id, n) =>
            `update public.users set deleted_at = now() - interval '300 days' + interval '${n} minutes' where id = '${id}';`,
        )
        .join('\n'),
    )
    const fallan = new Set(ids.slice(0, 100))
    const real = new SupabaseProofStorage(() => db)
    const lines: string[] = []
    const result = await purgeDeletedAccountProofs({
      retention: new SupabaseRetentionRepository(() => db),
      storage: {
        remove: async (bucket, paths) => {
          if (fallan.has((paths[0] as string).split('/')[0] as string)) {
            throw new Error('Storage caído a propósito')
          }
          await real.remove(bucket, paths)
        },
      },
      logger: createLogger({
        module: 'test',
        sink: { write: (_l: LogLevel, line: string) => void lines.push(line) },
      }),
    })
    expect(result.failed).toBe(100)
    expect(result.accounts).toBe(1)
    const ultima = ids[100] as string
    expect(await existe('payment-proofs', `${ultima}/masa-${runId}.png`)).toBe(false)
    expect(
      sql(`select (proofs_purged_at is not null)::text from public.users where id = '${ultima}';`),
    ).toBe('true')
    for (const id of ids.slice(0, 100)) {
      expect(
        sql(`select (proofs_purged_at is null)::text from public.users where id = '${id}';`),
      ).toBe('true')
    }
    expect(lines.join('\n')).not.toContain(ultima)

    // Con Storage sano, la siguiente corrida cierra las 100 que quedaban.
    const despues = await correr().summary
    expect(despues.failed).toBe(0)
    expect(despues.accounts).toBe(100)
  }, 120_000)
})

describe('CAX-004 · por PostgREST, nadie sin service_role alcanza la purga', () => {
  const URL_LOCAL = 'http://127.0.0.1:54321'
  const ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
  const opts = { auth: { persistSession: false, autoRefreshToken: false } }
  type Cli = ReturnType<typeof createClient>
  const clientes: { nombre: string; cli: Cli }[] = []
  // Intento de colar el bypass por una cabecera: PostgREST no la convierte en un GUC.
  let conCabecera: Cli

  async function entrar(email: string, headers?: Record<string, string>): Promise<Cli> {
    const cli = createClient(URL_LOCAL, ANON_KEY, { ...opts, global: { headers: headers ?? {} } })
    const { error } = await cli.auth.signInWithPassword({ email, password: CLAVE })
    if (error) throw new Error(`entrar falló: ${error.message}`)
    return cli
  }

  beforeAll(async () => {
    const { data, error } = await db.auth.admin.createUser({
      email: `purga-z-${runId}@integration.local`,
      password: CLAVE,
      email_confirm: true,
    })
    if (error) throw new Error(error.message)
    creados.push(data.user.id)
    clientes.push({ nombre: 'anon', cli: createClient(URL_LOCAL, ANON_KEY, opts) })
    clientes.push({ nombre: 'propio', cli: await entrar(`purga-b-${runId}@integration.local`) })
    clientes.push({ nombre: 'ajeno', cli: await entrar(`purga-z-${runId}@integration.local`) })
    conCabecera = await entrar(`purga-b-${runId}@integration.local`, {
      'x-tindivo-deleting-account': b.id,
      'tindivo.deleting_account': b.id,
      'x-deleting-account': b.id,
    })
    clientes.push({ nombre: 'propio con cabeceras', cli: conCabecera })
  })

  const estadoDeB = (): string =>
    sql(
      `select (proofs_purged_at is null and deleted_at is null)::text from public.users where id = '${b.id}';`,
    )
  const ajustes = (): string =>
    sql(`select value::text from public.app_settings where key = 'account_deletion';`)

  it('no pueden escribir users.proofs_purged_at ni users.deleted_at', async () => {
    for (const { nombre, cli } of clientes) {
      await cli
        .from('users')
        .update({ proofs_purged_at: new Date().toISOString() } as never)
        .eq('id', b.id)
      await cli
        .from('users')
        .update({ deleted_at: new Date().toISOString() } as never)
        .eq('id', b.id)
      expect(estadoDeB(), nombre).toBe('true')
    }
  })

  it('no pueden leer ni escribir app_settings.account_deletion', async () => {
    const original = ajustes()
    for (const { nombre, cli } of clientes) {
      const leer = await cli.from('app_settings').select('key,value').eq('key', 'account_deletion')
      expect(leer.data ?? [], `${nombre} lee`).toEqual([])
      await cli
        .from('app_settings')
        .update({ value: { proofRetentionDays: 1 } })
        .eq('key', 'account_deletion')
      await cli.from('app_settings').delete().eq('key', 'account_deletion')
      await cli
        .from('app_settings')
        .upsert({ key: 'account_deletion', value: { proofRetentionDays: 1 } })
      expect(ajustes(), `${nombre} escribe`).toBe(original)
    }
  })

  it('no pueden ejecutar list_proof_purge_due, list_user_proof_objects, proof_purge_precheck ni finish_proof_purge', async () => {
    for (const { nombre, cli } of clientes) {
      const llamadas = [
        cli.rpc('list_proof_purge_due', { p_limit: 100 } as never),
        cli.rpc('list_user_proof_objects', { p_user_id: b.id } as never),
        cli.rpc('finish_proof_purge', { p_user_id: b.id } as never),
        cli.rpc('proof_purge_precheck', { p_user_id: b.id } as never),
      ]
      for (const r of await Promise.all(llamadas)) {
        expect(r.error, nombre).not.toBeNull()
        expect(r.data, nombre).toBeNull()
        expect(r.error?.code, nombre).toBe('42501')
      }
    }
  })

  it('no pueden fijar tindivo.deleting_account por ninguna interfaz expuesta', async () => {
    for (const { nombre, cli } of clientes) {
      // `set_config` es de pg_catalog: PostgREST solo expone `public`.
      const r = await cli.rpc('set_config', {
        setting_name: 'tindivo.deleting_account',
        new_value: b.id,
        is_local: true,
      } as never)
      expect(r.error, nombre).not.toBeNull()
      expect(r.data, nombre).toBeNull()
    }
    // Con las cabeceras puestas, el GUC no llega: el UPDATE directo sigue sin anular el comprobante.
    await conCabecera
      .from('orders')
      .update({ comprobante_prepago_url: null })
      .eq('customer_user_id', b.id)
    expect(await referencia(b.orderId)).toBe(b.proof)
  })

  it('no pueden poner a NULL un comprobante propio con un UPDATE directo', async () => {
    for (const { nombre, cli } of clientes) {
      await cli.from('orders').update({ comprobante_prepago_url: null }).eq('id', b.orderId)
      await cli
        .from('orders')
        .update({ comprobante_prepago_url: null })
        .eq('customer_user_id', b.id)
      expect(await referencia(b.orderId), nombre).toBe(b.proof)
    }
  })

  it('catálogo: RLS activa y sin política de escritura para quien no es admin', () => {
    const rls = sql(`
      select string_agg(c.relname || '=' || c.relrowsecurity, ',' order by c.relname)
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname in ('users', 'app_settings', 'orders');`)
    expect(rls).toBe('app_settings=true,orders=true,users=true')

    const politicas = (tabla: string): string =>
      sql(`
        select coalesce(string_agg(policyname || ':' || cmd || ':' || roles::text || ':' ||
                 (qual like '%admin%'), ',' order by policyname), '')
          from pg_policies
         where schemaname = 'public' and tablename = '${tabla}'
           and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL');`)
    expect(politicas('users')).toBe('users_admin_all:ALL:{authenticated}:true')
    expect(politicas('app_settings')).toBe('as_admin_all:ALL:{authenticated}:true')
    expect(politicas('orders')).not.toContain('false')
    // Ninguna política de lectura abre la clave de la purga.
    expect(
      sql(`select count(*) from pg_policies where tablename = 'app_settings'
             and cmd in ('SELECT', 'ALL') and qual like '%account_deletion%';`),
    ).toBe('0')
  })

  it('catálogo: grants efectivos de las funciones (solo service_role) y de la tabla users', () => {
    const exec = sql(`
      select count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'public'
         and p.proname in ('list_proof_purge_due', 'list_user_proof_objects', 'finish_proof_purge',
           'proof_purge_precheck')
         and (has_function_privilege('anon', p.oid, 'execute')
           or has_function_privilege('authenticated', p.oid, 'execute'));`)
    expect(exec).toBe('0')
    // Desde la 0307 (CAX-001 de Codex, lote A R1) anon y authenticated ya no tienen escritura de
    // TABLA en `users`: los defaults de Supabase se retiraron. La RLS de arriba sigue siendo la
    // segunda barrera de `users.proofs_purged_at`/`deleted_at` y de `app_settings`.
    const grants = sql(`
      select coalesce(string_agg(grantee || ':' || privilege_type, ',' order by grantee), '')
        from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'users'
         and grantee in ('anon', 'authenticated') and privilege_type = 'UPDATE';`)
    expect(grants).toBe('')
  })
})

describe('Recuperación · reanudación tras un borrado parcial', () => {
  it('el primer intento borra un archivo y falla antes de finish; la corrida siguiente completa y marca', async () => {
    const g = await crearCliente('g', true)
    await borrarCuenta(g)
    envejecer(g, 91)
    expect(g.files).toHaveLength(3)

    // Storage borra el primer archivo y se cae con el segundo: `finish` no se llama.
    const real = new SupabaseProofStorage(() => db)
    const parcial = await purgeDeletedAccountProofs({
      retention: new SupabaseRetentionRepository(() => db),
      storage: {
        remove: async (bucket, paths) => {
          await real.remove(bucket, paths.slice(0, 1))
          throw new Error('Storage se cayó a la mitad')
        },
      },
      logger: createLogger({ module: 'test', sink: { write: () => undefined } }),
    })
    expect(parcial.failed).toBeGreaterThanOrEqual(1)
    expect(purgada(g)).toBe('null')
    expect(await referencia(g.orderId)).toBe(g.proof)
    let quedan = 0
    for (const f of g.files) if (await existe(f.bucket, f.path)) quedan += 1
    expect(quedan).toBe(2)

    // Reanudación: la cuenta sigue pendiente, se borra lo que faltaba y se marca.
    const completa = await correr().summary
    expect(completa.failed).toBe(0)
    for (const f of g.files) expect(await existe(f.bucket, f.path)).toBe(false)
    expect(await referencia(g.orderId)).toBeNull()
    expect(purgada(g)).not.toBe('null')
  })
})
