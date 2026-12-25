/**
 * Ensayo de las migraciones 0302–0311 de la versión final y de sus rollbacks (CAX-004, Codex lote A R1 y R2;
 * CAX-A2-001 y CAX-A2-004, versión final).
 *
 * CÓMO
 *   Cada escenario es UNA sesión `psql` dentro de una transacción que termina en `ROLLBACK`: la base
 *   compartida no cambia, pase lo que pase. El SQL de los archivos del repo entra por stdin en UTF-8 y con
 *   `ON_ERROR_STOP`. Primero se revierte todo hasta la base anterior a la 0302 (los rollbacks en orden
 *   inverso), se ponen los valores del escenario y se toma una instantánea: definiciones y permisos de las
 *   funciones que tocan estas migraciones, permisos de todas las tablas de `public`, privilegios por
 *   defecto y `app_settings`. Luego se aplica todo, se comprueba y se revierte otra vez.
 *
 * QUÉ AMARRA
 *   S1 · Con valores propios (validación 6, ventana 48): aplicar deja 8 y 48; revertir deja 6 y 48 y la
 *        instantánea coincide. Las cuatro RPC de la 0302 no existen y `migration_preimages` queda vacía.
 *        La escritura directa de `anon` y `authenticated` vuelve exactamente a la de antes de la 0307.
 *   S2 · Sin la clave de la ventana y sin `validationMinutes`: aplicar y revertir las deja ausentes.
 *   S3 · Sin la fila `timers`: aplicar la crea y revertir la quita.
 *   S4 · Con un pago único confirmado vivo, los rollbacks 0306 y 0303 se niegan con el mensaje de la
 *        guarda y no cambian nada.
 *   S5 · Con el pago confirmado ya cancelado bajo la 0306, los rollbacks pasan, el `refund_charge` se
 *        queda, `balance_due` lo incluye y `service_role` pierde el EXECUTE de `confirm_delivery_payment`.
 *   S6 · La base a la que se vuelve es la REAL, no la que dejan los propios rollbacks (S1–S3 solo prueban
 *        que revertir∘aplicar∘revertir = revertir):
 *        - Funciones: tras revertir, cada una tiene el md5 de `pg_get_functiondef` que da aplicar en la
 *          misma transacción su definición de la migración predecesora (0224, 0283, 0124 y 0179; y la
 *          0302 para `delivery_payment_proof_next_attempt` al revertir hasta la 0303). Su ACL es la que
 *          da la historia: los privilegios por defecto con que nace una función de `postgres` en `public`
 *          y después los REVOKE/GRANT de su última migración antes de la 0302 (0220, 0283, 0089, 0204 y
 *          0302). Los REVOKE/GRANT anteriores solo tocan esos mismos roles, así que el último manda.
 *          Las cuatro que solo impiden una segunda devolución o la registran (ver S6b) no vuelven: se quedan.
 *          `advance_order` vuelve a la 0224 y a la 0303 con una sola diferencia: el motivo por rol (ver S6f).
 *        - Tablas: tras revertir, el ACL de cada relación de `public` y los privilegios por defecto son
 *          los que la 0307 guardó en `migration_preimages` al aplicarse de verdad (en el `db reset`,
 *          encima de la 0306), no una lista medida a mano.
 *   S6b · Revertirlo todo conserva, byte a byte y con sus permisos, `handle_prepaid_refund_on_cancel` (0306),
 *        `resolve_appeal`, `register_appeal_refund` y `resolve_fraud_claim` (0310).
 *   S6c · Con todo revertido, un prepago verificado con la cobertura ya aprobada se cancela y queda UN cargo, con su
 *        revisión abierta (CAX-A2-001).
 *   S6d · Con todo revertido, cobertura y apelación del mismo pedido no se aprueban las dos, en ningún orden, y el
 *        reembolso ya enviado se registra (CAX-A2-004).
 *   S6e · Una apelación aprobada con el reembolso pendiente no frena la reversión, y se registra sin la 0310, con todo
 *        revertido hasta antes de la 0302 y después de reaplicar todo.
 *   S6f · Revertida solo la 0306, o todo, el negocio no puede cancelar un prepago verificado con un motivo que no
 *        devuelve: se niega sin cambiar nada. Con el suyo queda un cargo (CAX-A2-006).
 *   S7 · El rollback de la 0307 se niega si falta su preimagen.
 *
 * EL APAGADO DEL PRODUCTOR (CAX-004, Codex lote A R2)
 *   S5 · Además: con el interruptor apagado, `confirm_delivery_payment` se niega desde dentro
 *        (`payment_confirmation_disabled`), también para `postgres`.
 *   S8 · Una confirmación que ya bloqueó su pedido: el rollback (0306 y 0303) la espera, cuenta su
 *        confirmación y se niega.
 *   S9 · El rollback 0306 retenido de verdad (confirma) y una confirmación autorizada esperando su
 *        bloqueo: al despertar se niega (`payment_confirmation_disabled`, no `42501`) y no escribe nada.
 *        La base se restaura (migración 0306 + GRANT) en `finally` y otra vez en `afterEach`.
 *   S10 · Las guardas de los rollbacks 0306 y 0303 son el mismo texto, byte a byte.
 *   S11 · Hora punta: otro escritor retiene ROW EXCLUSIVE, el rollback 0306 real queda en cola detrás y
 *        la confirmación en cola detrás del rollback: se niega (`payment_confirmation_disabled`).
 *   S12 · Si la `confirm_delivery_payment` aplicada no trae el interruptor (una base con la 0302 vieja
 *        ya registrada), los rollbacks 0306 y 0303 se niegan sin cambiar nada.
 *
 *   S14 · Con la 0310, la 0309 y la 0306 revertidas de verdad y la aprobación de una cobertura en vuelo, cancelar el
 *        prepago verificado la espera y no carga otra devolución (CAX-A2-001).
 *
 * EL ORDEN DE REVERSIÓN
 *   S13 · Un rollback que pisaría lo que definió una migración posterior todavía aplicada (0303 y 0302 con la
 *        0306) se niega, dice cuál revertir primero y no cambia nada. El orden inverso lo
 *        prueba S1. Por eso S4, S8 y S12 ponen antes las funciones de antes de la 0306 (`antesDe`).
 */
import { execFileSync, spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as espera } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanup,
  localClient as db,
  type SeededOrder,
  seedPrepaidOrder,
  setOrderStatus,
} from './helpers/local-db'
import { sesionRetenida } from './helpers/psql-session'

const DB_CONTAINER = 'supabase_db_zpnipajgwfthxhdtzhly'
const SUPABASE_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../../supabase')
const CUSTOMER = 'e2e00000-0000-4000-8000-000000000003'

/** Las migraciones de la entrega, en el orden en que se aplican. */
const MIGRACIONES = [
  '0302_el_pago_unico_del_confiable_registra_su_captura',
  '0303_la_entrega_respeta_el_pago_confirmado',
  '0304_un_pago_rechazado_sin_resolver_no_deja_pedir_otro',
  '0305_el_negocio_tiene_ocho_minutos_para_validar',
  '0306_el_pago_confirmado_se_devuelve_y_no_castiga',
  '0307_client_roles_lose_direct_writes_on_server_owned_tables',
  '0308_balance_recalc_locks_the_business_first',
  '0309_an_approved_fraud_claim_does_not_refund_twice',
  '0310_an_appeal_and_a_coverage_do_not_refund_twice',
  '0311_a_retried_manual_order_does_not_duplicate',
]

const migracion = (n: string) => readFileSync(join(SUPABASE_DIR, 'migrations', `${n}.sql`), 'utf8')
const rollback = (n: string) =>
  readFileSync(join(SUPABASE_DIR, 'rollbacks', `${n}.rollback.sql`), 'utf8')

const aplicarTodo = () => MIGRACIONES.map(migracion).join('\n;\n')

/** Una migración del repo por su número (`0224` → su archivo). */
function migracionPorNumero(numero: string) {
  const archivo = readdirSync(join(SUPABASE_DIR, 'migrations')).find((f) =>
    f.startsWith(`${numero}_`),
  )
  if (!archivo) throw new Error(`no existe la migración ${numero}`)
  return readFileSync(join(SUPABASE_DIR, 'migrations', archivo), 'utf8')
}

/** La (última) sentencia `CREATE OR REPLACE FUNCTION public.<funcion>(` de una migración, entera. */
function definicionEn(numero: string, funcion: string) {
  const sql = migracionPorNumero(numero)
  const inicio = sql.toLowerCase().lastIndexOf(`create or replace function public.${funcion}(`)
  if (inicio < 0) throw new Error(`${numero} no define ${funcion}`)
  const d1 = sql.indexOf('$', inicio)
  const d2 = sql.indexOf('$', d1 + 1)
  const etiqueta = sql.slice(d1, d2 + 1)
  const cierre = sql.indexOf(etiqueta, d2 + 1)
  if (d1 < 0 || d2 < 0 || cierre < 0) throw new Error(`no se pudo cortar ${funcion} de ${numero}`)
  // Tras la etiqueta de cierre puede venir `;`, `LANGUAGE plpgsql;` o nada (fin del archivo, como en la
  // 0224): se corta en el `;` solo si entre medias no empieza otra sentencia.
  const finEtiqueta = cierre + etiqueta.length
  const fin = sql.indexOf(';', finEtiqueta)
  const otraSentencia = /^\s*(revoke|grant|create|comment|alter|do|drop|select|insert|update)\b/im
  if (fin < 0 || otraSentencia.test(sql.slice(finEtiqueta, fin))) {
    return `${sql.slice(inicio, finEtiqueta)};`
  }
  return sql.slice(inicio, fin + 1)
}

/** Los REVOKE y GRANT de una migración sobre `public.<funcion>(`, en orden. */
function aclEn(numero: string, funcion: string) {
  const sql = migracionPorNumero(numero)
  const sentencias: string[] = []
  let pos = 0
  for (const linea of sql.split('\n')) {
    const t = linea.trimStart().toLowerCase()
    if (t.startsWith('revoke ') || t.startsWith('grant ')) {
      const sentencia = sql.slice(pos, sql.indexOf(';', pos) + 1)
      if (sentencia.toLowerCase().includes(`function public.${funcion}(`))
        sentencias.push(sentencia)
    }
    pos += linea.length + 1
  }
  if (!sentencias.length) throw new Error(`${numero} no tiene REVOKE/GRANT sobre ${funcion}`)
  return sentencias.join('\n')
}

/**
 * Aplica la definición predecesora de `funcion` y le rehace la ACL como la dejó la historia: la de una
 * función recién creada por `postgres` en `public` (EXECUTE para PUBLIC más los privilegios por defecto
 * del esquema) y luego los REVOKE/GRANT de `numeroAcl`.
 */
function predecesora(numeroCuerpo: string, numeroAcl: string, funcion: string) {
  return `
${definicionEn(numeroCuerpo, funcion)}
;
do $acl$
declare v_fn text; g record;
begin
  select p.oid::regprocedure::text into strict v_fn from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = '${funcion}';
  execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  execute format('grant execute on function %s to public', v_fn);
  for g in select a.grantee from pg_default_acl d, aclexplode(d.defaclacl) a
            where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace
              and d.defaclobjtype = 'f' and a.privilege_type = 'EXECUTE'
              and a.grantee <> 'postgres'::regrole loop
    execute format('grant execute on function %s to %I', v_fn, g.grantee::regrole::text);
  end loop;
end $acl$;
${aclEn(numeroAcl, funcion)}
`
}

/** ACL explotada y ordenada (grantee:privilegio): un REVOKE + GRANT puede reordenar el arreglo. */
const aclTexto = (acl: string) => `coalesce((select string_agg(case when a.grantee = 0 then 'PUBLIC'
    else a.grantee::regrole::text end || ':' || a.privilege_type, ',' order by 1)
  from aclexplode(${acl}) a), '')`

/** md5 del cuerpo y ACL de las funciones dadas. */
const funciones = (nombres: string[]) => `
select 'FN|' || p.proname || '|' || md5(pg_get_functiondef(p.oid)) || '|' ||
       ${aclTexto("coalesce(p.proacl, acldefault('f', p.proowner))")}
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in (${nombres.map((n) => `'${n}'`).join(', ')})
 order by 1;
`

/** ACL de las relaciones de `public` y privilegios por defecto de `postgres` ahí, tal como están. */
const TABLAS_VIVAS = `
select 'TBL|' || c.relname || '|' || ${aclTexto("coalesce(c.relacl, acldefault('r', c.relowner))")}
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
   and c.relname <> 'migration_preimages'
 order by 1;
select 'DACL|' || coalesce((select ${aclTexto('d.defaclacl')} from pg_default_acl d
   where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace
     and d.defaclobjtype = 'r'), 'SIN_FILA');
`

/** Lo mismo, leído de la preimagen que guardó la 0307 al aplicarse. */
const TABLAS_PREIMAGEN = `
select 'TBL|' || c.relname || '|' || ${aclTexto(`coalesce((select array_agg(x)::aclitem[]
    from jsonb_array_elements_text(p.value) x), acldefault('r', c.relowner))`)}
  from public.migration_preimages p
  join pg_class c on c.oid = to_regclass(substr(p.item, length('relacl:') + 1))
 where p.migration = '0307' and p.item like 'relacl:%'
   and c.relname <> 'migration_preimages'
 order by 1;
select 'DACL|' || coalesce((select case when p.existed then ${aclTexto(`(select array_agg(x)::aclitem[]
    from jsonb_array_elements_text(p.value) x)`)} else 'SIN_FILA' end
   from public.migration_preimages p
  where p.migration = '0307' and p.item = 'default_acl:postgres:public:r'), 'SIN_PREIMAGEN');
`
/** Rollbacks en orden inverso; `hasta` (incluida) corta la cadena antes de llegar a la 0302. */
const revertirTodo = (hasta = MIGRACIONES[0]) => {
  const desde = MIGRACIONES.indexOf(hasta)
  return MIGRACIONES.slice(desde).reverse().map(rollback).join('\n;\n')
}

/**
 * Lo que debe volver a quedar igual. Los permisos se comparan explotados y ordenados (aclexplode): un
 * REVOKE + GRANT puede reordenar el arreglo de `relacl` sin cambiar nada.
 */
const INSTANTANEA = `
select 'SNAP|fn|' || p.proname || '|' || md5(pg_get_functiondef(p.oid)) || '|' ||
       coalesce((select string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ',' order by 1)
                   from aclexplode(p.proacl) a), '')
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in ('advance_order', 'create_customer_order', 'handle_prepaid_refund_on_cancel',
                     'recalc_business_balance', 'delivery_payment_proof_next_attempt',
                     'resolve_fraud_claim')
union all
select 'SNAP|tbl|' || c.relname || '|' ||
       coalesce((select string_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                                   || ':' || a.privilege_type, ',' order by 1)
                   from aclexplode(c.relacl) a), '')
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
   -- La tabla de preimágenes la crea la 0304 y su rollback la deja (vacía): se mira aparte (VAL|preimages).
   and c.relname <> 'migration_preimages'
union all
select 'SNAP|dacl|' || d.defaclobjtype::text || '|' ||
       coalesce((select string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ',' order by 1)
                   from aclexplode(d.defaclacl) a), '')
  from pg_default_acl d
 where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace
union all
select 'SNAP|set|' || s.key || '|' || s.value::text from public.app_settings s
order by 1;
`

/** Valores que lee cada escenario. */
const VALORES = `
select 'VAL|validation|' || coalesce((select value -> 'validationMinutes' from public.app_settings where key = 'timers')::text, 'AUSENTE');
select 'VAL|timers|' || (select count(*) from public.app_settings where key = 'timers');
select 'VAL|window|' || coalesce((select value from public.app_settings where key = 'payment_block_window_hours')::text, 'AUSENTE');
select 'VAL|rpc0302|' || (select count(*) from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('reject_delivery_payment_proof', 'confirm_delivery_payment',
                   'register_delivery_payment_proof', 'delivery_payment_proof_next_attempt'));
select 'VAL|anonFull|' || (select count(*) from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
     and has_table_privilege('anon', c.oid, 'INSERT') and has_table_privilege('anon', c.oid, 'UPDATE')
     and has_table_privilege('anon', c.oid, 'DELETE') and has_table_privilege('anon', c.oid, 'TRUNCATE'));
select 'VAL|anonAny|' || (select count(*) from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
     and (has_table_privilege('anon', c.oid, 'INSERT') or has_table_privilege('anon', c.oid, 'UPDATE')
       or has_table_privilege('anon', c.oid, 'DELETE') or has_table_privilege('anon', c.oid, 'TRUNCATE')));
select 'VAL|authOnly|' || coalesce((select string_agg(t.relname || ':' || t.privs, ';' order by t.relname) from (
   select c.relname, string_agg(p.priv, ',' order by p.priv) as privs
     from pg_class c cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) as p(priv)
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
      and has_table_privilege('authenticated', c.oid, p.priv)
      and not has_table_privilege('anon', c.oid, p.priv)
    group by c.relname) t), '');
select 'VAL|preimages|' || case when to_regclass('public.migration_preimages') is null then 'SIN_TABLA'
  else (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.migration_preimages', false, true, '')))[1]::text end;
`

type Salida = { code: number | null; lineas: string[]; stderr: string }

/** Corre `sql` en una sesión psql dentro de BEGIN … ROLLBACK. Nunca confirma nada. */
function sesion(sql: string): Promise<Salida> {
  return new Promise((resolve, reject) => {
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
    let out = ''
    let err = ''
    proc.stdout.on('data', (d) => {
      out += String(d)
    })
    proc.stderr.on('data', (d) => {
      err += String(d)
    })
    proc.on('error', reject)
    proc.on('close', (code) =>
      resolve({ code, lineas: out.split(/\r?\n/).filter(Boolean), stderr: err }),
    )
    const guion = [
      "SET client_encoding = 'UTF8';",
      "SET lock_timeout = '15s';",
      'BEGIN;',
      sql,
      ';',
      'ROLLBACK;',
      '',
    ].join('\n')
    proc.stdin.end(Buffer.from(guion, 'utf8'))
  })
}

/** Las líneas con una etiqueta, sin la etiqueta. */
const conEtiqueta = (lineas: string[], etiqueta: string) =>
  lineas.filter((l) => l.startsWith(`${etiqueta}|`)).map((l) => l.slice(etiqueta.length + 1))

/** Separa lo que imprimió cada marcador `MARK|<n>`. */
function tramos(lineas: string[]) {
  const out: Record<string, string[]> = {}
  let actual = '_'
  for (const l of lineas) {
    if (l.startsWith('MARK|')) {
      actual = l.slice(5)
      out[actual] = []
    } else {
      out[actual] ??= []
      out[actual].push(l)
    }
  }
  return out
}

/**
 * Escritura directa de los roles de cliente ANTES de la 0307 (preimagen medida el 2026-12-20 en la 0306): 42
 * tablas con los cuatro privilegios para `anon` y `authenticated`, y además, solo para `authenticated`, la
 * tienda con INSERT, UPDATE y DELETE y `order_review_dismissals` con INSERT. El rollback de la 0307 la repone.
 */
const ESCRITURA_ANTES_DE_0307 = {
  anonFull: '42',
  anonAny: '42',
  authOnly:
    'order_review_dismissals:INSERT;store_categories:DELETE,INSERT,UPDATE;' +
    'store_product_images:DELETE,INSERT,UPDATE;store_products:DELETE,INSERT,UPDATE',
}

const marca = (n: string) => `select 'MARK|${n}';`

const valores = (lineas: string[]) =>
  Object.fromEntries(
    conEtiqueta(lineas, 'VAL').map((l) => {
      const i = l.indexOf('|')
      return [l.slice(0, i), l.slice(i + 1)]
    }),
  )

/** Aplica → mira → revierte → mira, con la instantánea antes y después. */
async function ensayo(preparar: string) {
  const r = await sesion(
    [
      revertirTodo(),
      preparar,
      marca('base'),
      INSTANTANEA,
      VALORES,
      aplicarTodo(),
      marca('aplicado'),
      VALORES,
      revertirTodo(),
      marca('revertido'),
      INSTANTANEA,
      VALORES,
    ].join('\n;\n'),
  )
  expect(r.code, r.stderr).toBe(0)
  const t = tramos(r.lineas)
  return {
    base: { snap: conEtiqueta(t.base ?? [], 'SNAP'), val: valores(t.base ?? []) },
    aplicado: { val: valores(t.aplicado ?? []) },
    revertido: { snap: conEtiqueta(t.revertido ?? [], 'SNAP'), val: valores(t.revertido ?? []) },
  }
}

// ── Pago único confirmado (S4, S5) ─────────────────────────────────────────────
const sembrados: SeededOrder[] = []

/** Pago único aceptado por el negocio y todavía sin confirmar. */
async function pagoUnicoAceptado() {
  const seed = await seedPrepaidOrder({
    paymentIntent: 'pending_yape',
    status: 'pending_acceptance',
    source: 'customer_pwa',
  })
  sembrados.push(seed)
  await db.from('orders').update({ customer_user_id: CUSTOMER }).eq('id', seed.orderId)
  await setOrderStatus(seed.orderId, 'confirmed')
  return seed
}

async function pagoUnicoConfirmado() {
  const seed = await pagoUnicoAceptado()
  const { error } = await db.rpc('confirm_delivery_payment', {
    p_order_id: seed.orderId,
    p_actor_user_id: seed.userId,
  })
  if (error) throw new Error(`no se pudo confirmar el pago: ${error.message}`)
  return seed
}

const CONFIRM_SERVICE = `select 'VAL|confirmService|' || coalesce(
  (select has_function_privilege('service_role', p.oid, 'EXECUTE')::text
     from pg_proc p where p.oid = to_regprocedure('public.confirm_delivery_payment(uuid,uuid)')),
  'NO_EXISTE');`

async function limpiar(s: SeededOrder) {
  await db.from('order_event_log').delete().eq('order_id', s.orderId)
  await db.from('reports').delete().eq('order_id', s.orderId)
  await cleanup(s)
}

afterEach(async () => {
  while (sembrados.length) {
    const s = sembrados.pop()
    if (s) await limpiar(s)
  }
})

// ── Sesiones fuera del ensayo (S8, S9) ────────────────────────────────────────

/** Una consulta suelta, fuera de toda transacción del ensayo. */
const consulta = (sql: string) =>
  execFileSync('docker', ['exec', DB_CONTAINER, 'psql', '-U', 'postgres', '-X', '-tAc', sql], {
    encoding: 'utf8',
  }).trim()

/** Corre `sql` en una sesión psql que SÍ confirma (BEGIN … COMMIT). Solo para restaurar (S9). */
function sesionQueConfirma(sql: string): Promise<Salida> {
  return new Promise((resolve, reject) => {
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
    let out = ''
    let err = ''
    proc.stdout.on('data', (d) => {
      out += String(d)
    })
    proc.stderr.on('data', (d) => {
      err += String(d)
    })
    proc.on('error', reject)
    proc.on('close', (code) =>
      resolve({ code, lineas: out.split(/\r?\n/).filter(Boolean), stderr: err }),
    )
    const guion = ["SET client_encoding = 'UTF8';", 'BEGIN;', sql, ';', 'COMMIT;', ''].join('\n')
    proc.stdin.end(Buffer.from(guion, 'utf8'))
  })
}

/** Lo que el rollback 0306 de S9 toca y la restauración debe dejar igual: cuerpo y ACL. */
const INSTANTANEA_S9 = `select string_agg(p.proname || '|' || md5(pg_get_functiondef(p.oid)) || '|' ||
    coalesce((select string_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                                || ':' || a.privilege_type, ',' order by 1)
                from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a), ''), ' ; '
    order by p.proname)
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in ('advance_order', 'handle_prepaid_refund_on_cancel',
                     'delivery_payment_proof_next_attempt', 'confirm_delivery_payment')`

const ARCHIVO_0306 = '0306_el_pago_confirmado_se_devuelve_y_no_castiga'
const ARCHIVO_0303 = '0303_la_entrega_respeta_el_pago_confirmado'
const ARCHIVO_0310 = '0310_an_appeal_and_a_coverage_do_not_refund_twice'

/**
 * Lo que hay que correr antes de un rollback para llegar a su guarda de CAX-004. El de la 0303 se niega antes si la
 * 0306 sigue aplicada (S13), y el de la 0306 no puede ir delante: apaga la confirmación.
 */
const antesDe = (n: string) =>
  n === ARCHIVO_0303
    ? `${migracion(ARCHIVO_0303)}\n;\n${definicionEn('0302', 'delivery_payment_proof_next_attempt')}`
    : ''

/** La negativa del motivo por rol, tal como está en la 0306, sin el comentario que lleva encima. */
const MOTIVO_POR_ROL = (() => {
  const sql = migracionPorNumero('0306')
  const inicio = sql.indexOf("      IF COALESCE(p_params ->> 'reason', 'business_cancelled')")
  const cierre = '      END IF;\n'
  const fin = sql.indexOf(cierre, inicio)
  if (inicio < 0 || fin < 0) throw new Error('no encuentro el motivo por rol en la 0306')
  return sql.slice(inicio, fin + cierre.length)
})()

/** Vuelve a poner la 0306 y el interruptor encendido, confirmando. Idempotente. */
async function restaurarS9() {
  const r = await sesionQueConfirma(
    [
      migracion(ARCHIVO_0306),
      'GRANT EXECUTE ON FUNCTION public.confirm_delivery_payment(uuid, uuid) TO service_role;',
    ].join('\n;\n'),
  )
  expect(r.code, `no se pudo restaurar la 0306: ${r.stderr}`).toBe(0)
}

/**
 * `confirm_delivery_payment` de la 0302 SIN el bloque del interruptor de CAX-004: la que tendría una
 * base que aplicó la 0302 antes de que se editara en su sitio (S12).
 */
function confirmSinInterruptor() {
  const def = definicionEn('0302', 'confirm_delivery_payment')
  const inicio = def.indexOf('  -- CAX-004 (Codex, lote A R2): interruptor de apagado.')
  const cierre = '  END IF;\n'
  const fin = def.indexOf(cierre, inicio)
  if (inicio < 0 || fin < 0) throw new Error('no encuentro el interruptor en la 0302')
  return def.slice(0, inicio) + def.slice(fin + cierre.length)
}

/** Espera (hasta ~2 s) a que un backend que cumpla `filtro` esté esperando un bloqueo. */
async function esperandoBloqueo(filtro: string) {
  for (let i = 0; i < 80; i++) {
    const n = consulta(`select count(*) from pg_stat_activity
                         where wait_event_type = 'Lock' and pid <> pg_backend_pid() and ${filtro}`)
    if (n !== '0') return true
    await espera(25)
  }
  return false
}

/** El texto entre los marcadores de la guarda de CAX-004 de un rollback. */
function guardaDe(n: string) {
  const sql = rollback(n)
  const inicio = sql.indexOf('-- >>> GUARDA CAX-004')
  const fin = sql.indexOf('-- <<< GUARDA CAX-004')
  if (inicio < 0 || fin < 0) return null
  return sql.slice(inicio, fin)
}

describe('ensayo de aplicar y revertir 0302–0311', () => {
  it('S1. con valores propios, revertir devuelve 6 y 48 y la instantánea coincide', async () => {
    const e = await ensayo(`
      update public.app_settings set value = jsonb_set(value, '{validationMinutes}', '6'::jsonb, true)
       where key = 'timers';
      insert into public.app_settings (key, value) values ('payment_block_window_hours', '48'::jsonb)
      on conflict (key) do update set value = excluded.value;
    `)
    expect(e.base.val).toMatchObject({ validation: '6', window: '48', rpc0302: '0' })
    expect(e.aplicado.val).toMatchObject({ validation: '8', window: '48', rpc0302: '4' })
    expect(e.revertido.val).toMatchObject({
      validation: '6',
      window: '48',
      rpc0302: '0',
      preimages: '0',
    })
    expect(e.revertido.snap).toEqual(e.base.snap)
    expect(e.base.snap.length).toBeGreaterThan(60)
    // La 0307 cierra la escritura directa y su rollback la deja como estaba antes.
    expect(e.base.val).toMatchObject(ESCRITURA_ANTES_DE_0307)
    expect(e.aplicado.val).toMatchObject({ anonFull: '0', anonAny: '0' })
    expect(e.revertido.val).toMatchObject(ESCRITURA_ANTES_DE_0307)
  })

  it('S2. sin la clave de la ventana ni validationMinutes, las dos siguen ausentes', async () => {
    const e = await ensayo(`
      delete from public.app_settings where key = 'payment_block_window_hours';
      update public.app_settings set value = value - 'validationMinutes' where key = 'timers';
    `)
    expect(e.base.val).toMatchObject({ validation: 'AUSENTE', window: 'AUSENTE', timers: '1' })
    expect(e.aplicado.val).toMatchObject({ validation: '8', window: '24' })
    expect(e.revertido.val).toMatchObject({
      validation: 'AUSENTE',
      window: 'AUSENTE',
      timers: '1',
      preimages: '0',
    })
    expect(e.revertido.snap).toEqual(e.base.snap)
  })

  it('S3. sin la fila timers, aplicar la crea y revertir la quita', async () => {
    const e = await ensayo(`delete from public.app_settings where key = 'timers';`)
    expect(e.base.val).toMatchObject({ timers: '0' })
    expect(e.aplicado.val).toMatchObject({ timers: '1', validation: '8' })
    expect(e.revertido.val).toMatchObject({ timers: '0', preimages: '0' })
    expect(e.revertido.snap).toEqual(e.base.snap)
  })

  it('S4. con un pago único confirmado vivo, los rollbacks 0306 y 0303 se niegan y no cambian nada', async () => {
    const seed = await pagoUnicoConfirmado()
    const { data: antes } = await db.from('orders').select('*').eq('id', seed.orderId).single()

    for (const n of [ARCHIVO_0306, ARCHIVO_0303]) {
      const r = await sesion([antesDe(n), rollback(n)].join('\n;\n'))
      expect(r.code, `${n} debió negarse`).not.toBe(0)
      expect(r.stderr).toContain('No se revierte: 1 pago(s) único(s) confirmado(s) siguen vivos')
      expect(r.stderr).toContain(String(antes?.short_id))
    }

    const { data: despues } = await db.from('orders').select('*').eq('id', seed.orderId).single()
    expect(despues).toEqual(antes)
    const r = await sesion(CONFIRM_SERVICE)
    expect(valores(r.lineas).confirmService).toBe('true')
  })

  it('S5. con el pago confirmado ya cancelado, los rollbacks pasan, el refund_charge se queda y confirmar se apaga', async () => {
    const seed = await pagoUnicoConfirmado()
    const { error } = await db.rpc('advance_order', {
      p_order_id: seed.orderId,
      p_actor_user_id: seed.userId,
      p_actor_role: 'business',
      p_action: 'cancel',
      p_params: { reason: 'business_cancelled', cancelReasonDetail: 'other' },
    })
    expect(error).toBeNull()

    const cargos = `
      select 'VAL|refunds|' || (select count(*) from public.business_charges
        where order_id = '${seed.orderId}' and charge_type = 'refund_charge');
      select 'VAL|balanceOk|' || (select b.balance_due = coalesce((select sum(bc.amount)
        from public.business_charges bc where bc.business_id = b.id and bc.status = 'pending'), 0)
        and b.balance_due > 0 from public.businesses b where b.id = '${seed.businessId}');
    `
    // CAX-004: con el interruptor apagado, ni el dueño confirma. La sesión es `postgres`, que salta el
    // control de permisos al llamar: lo que la para es el control dentro de la función.
    const compuerta = `
      DO $gate$
      DECLARE v_hint text;
      BEGIN
        PERFORM public.confirm_delivery_payment('${seed.orderId}', '${seed.userId}');
        PERFORM set_config('tindivo.cax004_gate', 'SIN_ERROR', true);
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
        PERFORM set_config('tindivo.cax004_gate', coalesce(nullif(v_hint, ''), SQLSTATE), true);
      END $gate$;
      select 'VAL|gate|' || current_setting('tindivo.cax004_gate');
    `
    const r = await sesion(
      [
        revertirTodo('0303_la_entrega_respeta_el_pago_confirmado'),
        marca('sin0303'),
        cargos,
        CONFIRM_SERVICE,
        compuerta,
        rollback(MIGRACIONES[0]),
        marca('sin0302'),
        cargos,
      ].join('\n;\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    const t = tramos(r.lineas)
    expect(valores(t.sin0303 ?? [])).toEqual({
      refunds: '1',
      balanceOk: 'true',
      confirmService: 'false',
      gate: 'payment_confirmation_disabled',
    })
    expect(valores(t.sin0302 ?? [])).toEqual({ refunds: '1', balanceOk: 'true' })
  })

  it('S6. revertir deja las funciones de las predecesoras y los permisos que la 0307 encontró', async () => {
    const BASE = [
      ['0224', '0220', 'advance_order'],
      ['0283', '0283', 'create_customer_order'],
      ['0179', '0204', 'recalc_business_balance'],
    ] as const
    const nombres = BASE.map(([, , f]) => f)
    const r = await sesion(
      [
        marca('preimagen'),
        TABLAS_PREIMAGEN,
        revertirTodo('0303_la_entrega_respeta_el_pago_confirmado'),
        marca('en0302'),
        funciones(['delivery_payment_proof_next_attempt']),
        predecesora('0302', '0302', 'delivery_payment_proof_next_attempt'),
        marca('en0302Esperado'),
        funciones(['delivery_payment_proof_next_attempt']),
        rollback(MIGRACIONES[0]),
        marca('base'),
        TABLAS_VIVAS,
        funciones(nombres),
        // Lo único que se conserva en `advance_order` es el motivo por rol: sin él, es byte a byte la de la 0224.
        `do $sin$ declare v text := pg_get_functiondef(
             'public.advance_order(uuid,uuid,public.user_role,text,jsonb)'::regprocedure);
           v_motivo text := $motivo$${MOTIVO_POR_ROL}$motivo$;
           v_desde int := strpos(v, '      -- EL MOTIVO LO FIJA EL ROL: se conserva de la 0306');
           v_hasta int := strpos(v, v_motivo);
         begin
           if v_desde = 0 or v_hasta = 0 then raise exception 'S6: falta el motivo por rol'; end if;
           execute left(v, v_desde - 2) || substr(v, v_hasta + length(v_motivo));
         end $sin$`,
        marca('baseSinMotivo'),
        funciones(nombres),
        ...BASE.map(([cuerpo, acl, f]) => predecesora(cuerpo, acl, f)),
        marca('baseEsperada'),
        funciones(nombres),
      ].join('\n;\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    const t = tramos(r.lineas)
    const fn = (k: string) => conEtiqueta(t[k] ?? [], 'FN')
    const tablas = (k: string) => [
      ...conEtiqueta(t[k] ?? [], 'TBL'),
      ...conEtiqueta(t[k] ?? [], 'DACL'),
    ]

    expect(fn('en0302')).toHaveLength(1)
    expect(fn('en0302')).toEqual(fn('en0302Esperado'))
    expect(fn('base')).toHaveLength(3)
    expect(fn('baseSinMotivo')).toEqual(fn('baseEsperada'))
    const sinAdvance = (k: string) => fn(k).filter((l) => !l.startsWith('advance_order|'))
    expect(sinAdvance('base')).toEqual(sinAdvance('baseEsperada'))
    // Ninguna lleva EXECUTE para los clientes: solo el dueño y service_role.
    for (const l of fn('base'))
      expect(l.split('|')[2]).toBe('postgres:EXECUTE,service_role:EXECUTE')

    expect(conEtiqueta(t.preimagen ?? [], 'TBL').length).toBeGreaterThan(50)
    expect(conEtiqueta(t.preimagen ?? [], 'DACL')).not.toEqual(['SIN_PREIMAGEN'])
    expect(tablas('base')).toEqual(tablas('preimagen'))
  })

  /** Las que solo impiden una segunda devolución, o registran la que ya salió: sobreviven a la reversión. */
  const CONSERVADAS = [
    'handle_prepaid_refund_on_cancel',
    'resolve_appeal',
    'register_appeal_refund',
    'resolve_fraud_claim',
  ]

  it('S6b. revertirlo todo conserva las funciones que impiden una segunda devolución, con sus permisos', async () => {
    const r = await sesion(
      [
        marca('viva'),
        funciones(CONSERVADAS),
        revertirTodo(),
        marca('revertida'),
        funciones(CONSERVADAS),
      ].join('\n;\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    const t = tramos(r.lineas)
    expect(conEtiqueta(t.viva ?? [], 'FN')).toHaveLength(4)
    expect(t.revertida).toEqual(t.viva)
  })

  /** Una apelación aprobada con el reembolso pendiente, como la deja `resolve_appeal`. */
  const apelacionAprobada = (seed: SeededOrder) => `
    insert into public.reports (type, status, appeal_status, refund_status, order_id, business_id, description)
    values ('rejected_proof_disputed', 'resolved', 'approved', 'pending', '${seed.orderId}', '${seed.businessId}', 'S6')`
  /** La misma apelación, todavía sin resolver. */
  const apelacionPendiente = (seed: SeededOrder) => `
    insert into public.reports (type, status, appeal_status, order_id, business_id, description)
    values ('rejected_proof_disputed', 'open', 'pending', '${seed.orderId}', '${seed.businessId}', 'S6')`
  /** La sesión actúa como el admin del seed: las RPC de apelaciones leen `auth.uid()`. */
  const COMO_ADMIN = `select set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', (
      select user_id from public.user_roles where role = 'admin' limit 1))::text, true) is not null`
  /** Registra el reembolso (50 del pedido + 3 de envío) y deja lo que respondió en `VAL|<momento>`. */
  const registrarReembolso = (seed: SeededOrder, momento: string) => `
    select 'VAL|${momento}|' || (public.register_appeal_refund(r.id, 53, 'refunds/s6.png', null) ->> 'refundStatus')
      from public.reports r where r.order_id = '${seed.orderId}'`
  /** Cuántas devoluciones tiene el pedido en el libro, y cuánto suman. */
  const devoluciones = (seed: SeededOrder, momento: string) => `
    select 'VAL|${momento}|' || count(*) || '/' || coalesce(sum(c.amount), 0)::numeric(10,2)
      from public.business_charges c
     where c.order_id = '${seed.orderId}' and c.charge_type = 'refund_charge'`

  /** Aprueba o rechaza algo y deja en `VAL|<momento>` el hint de la negativa, o `OK` si pasó. */
  const intentar = (momento: string, sentencia: string) => `
    do $i$ declare v_hint text; begin
      perform set_config('tindivo.i', 'OK', true);
      begin
        ${sentencia};
      exception when raise_exception then
        get stacked diagnostics v_hint = pg_exception_hint;
        perform set_config('tindivo.i', v_hint, true);
      end;
    end $i$;
    select 'VAL|${momento}|' || current_setting('tindivo.i')`
  const aprobarCobertura = (seed: SeededOrder) =>
    `perform public.resolve_fraud_claim(c.id, null, true, null)
       from public.fraud_coverage_claims c where c.order_id = '${seed.orderId}'`
  const aprobarApelacion = (seed: SeededOrder) =>
    `perform public.resolve_appeal(r.id, 'favor_cliente')
       from public.reports r where r.order_id = '${seed.orderId}' and r.type = 'rejected_proof_disputed'`
  const reclamar = (seed: SeededOrder) =>
    `select public.create_fraud_claim('${seed.orderId}', '${seed.userId}', 53, 'S6') is not null`

  it.each([
    ['0306', ARCHIVO_0306],
    ['0302', MIGRACIONES[0]],
  ])('S6c. revertido hasta la %s, cancelar un prepago verificado que ya tiene su devolución no carga otra', async (_n, hasta) => {
    const seed = await seedPrepaidOrder()
    sembrados.push(seed)
    const r = await sesion(
      [
        // Un prepago que el negocio ya verificó, vivo, con su cobertura aprobada: lo que la guarda no cuenta.
        `update public.orders set status = 'preparing', payment_proof_status = 'verified',
                payment_verified_at = now() where id = '${seed.orderId}'`,
        reclamar(seed),
        intentar('cobertura', aprobarCobertura(seed)),
        revertirTodo(hasta),
        `select public.advance_order('${seed.orderId}', '${seed.userId}', 'business', 'cancel',
           '{"reason":"business_cancelled","cancelReasonDetail":"other"}') is not null`,
        devoluciones(seed, 'libro'),
        `select 'VAL|revision|' || count(*) from public.reports
          where order_id = '${seed.orderId}' and type = 'prepay_refund_review' and status = 'open'`,
      ].join('\n;\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    expect(valores(r.lineas)).toEqual({ cobertura: 'OK', libro: '1/53.00', revision: '1' })
  })

  it.each([
    ['0306', ARCHIVO_0306],
    ['0302', MIGRACIONES[0]],
  ])('S6f. revertido hasta la %s, el negocio no cancela un prepago verificado con un motivo que no devuelve', async (_n, hasta) => {
    const seed = await seedPrepaidOrder()
    sembrados.push(seed)
    const estado = (momento: string) => `
      select 'VAL|${momento}|' || o.status || '/' || coalesce(o.cancel_reason::text, '-') || '/' ||
             (select count(*) from public.business_charges c where c.order_id = o.id) || '/' ||
             (select count(*) from public.reports r where r.order_id = o.id)
        from public.orders o where o.id = '${seed.orderId}'`
    const cancelar = (rol: string, reason: string) =>
      `perform public.advance_order('${seed.orderId}', '${seed.userId}', '${rol}', 'cancel',
         '{"reason":"${reason}","cancelReasonDetail":"other"}')`
    // `raise_exception` sin hint: se guarda el mensaje.
    const intentarMotivo = (momento: string, sentencia: string) => `
      do $i$ declare v_msg text; begin
        perform set_config('tindivo.i', 'OK', true);
        begin
          ${sentencia};
        exception when raise_exception then
          get stacked diagnostics v_msg = message_text;
          perform set_config('tindivo.i', v_msg, true);
        end;
      end $i$;
      select 'VAL|${momento}|' || current_setting('tindivo.i')`
    const OTROS = ['customer_cancelled', 'no_show', 'proof_rejected_final', 'admin_cancelled']
    const r = await sesion(
      [
        `update public.orders set status = 'preparing', payment_proof_status = 'verified',
                payment_verified_at = now() where id = '${seed.orderId}'`,
        revertirTodo(hasta),
        ...OTROS.map((m) => intentarMotivo(m, cancelar('business', m))),
        intentarMotivo('adminComoNegocio', cancelar('admin', 'business_cancelled')),
        estado('sinCambios'),
        intentarMotivo('suyo', cancelar('business', 'business_cancelled')),
        estado('cancelado'),
        devoluciones(seed, 'libro'),
      ].join('\n;\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    const NEGADO = 'Motivo de cancelacion no valido para quien cancela'
    expect(valores(r.lineas)).toMatchObject({
      ...Object.fromEntries(OTROS.map((m) => [m, NEGADO])),
      adminComoNegocio: NEGADO,
      sinCambios: 'preparing/-/0/0',
      suyo: 'OK',
      libro: '1/53.00',
    })
    expect(valores(r.lineas).cancelado).toMatch(/^cancelled\/business_cancelled\/1\//)
  })

  it('S6d. con todo revertido, cobertura y apelación no se aprueban las dos y el reembolso enviado se registra', async () => {
    const seed = await seedPrepaidOrder()
    sembrados.push(seed)
    const r = await sesion(
      [
        COMO_ADMIN,
        reclamar(seed),
        apelacionPendiente(seed),
        revertirTodo(),
        // Primero la cobertura.
        'savepoint s6d',
        intentar('cobertura1', aprobarCobertura(seed)),
        intentar('apelacion2', aprobarApelacion(seed)),
        devoluciones(seed, 'libroA'),
        'rollback to savepoint s6d',
        // Primero la apelación.
        intentar('apelacion1', aprobarApelacion(seed)),
        intentar('cobertura2', aprobarCobertura(seed)),
        registrarReembolso(seed, 'reembolso'),
        intentar('cobertura3', aprobarCobertura(seed)),
        devoluciones(seed, 'libroB'),
      ].join('\n;\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    expect(valores(r.lineas)).toEqual({
      cobertura1: 'OK',
      apelacion2: 'refund_already_registered',
      libroA: '1/53.00',
      apelacion1: 'OK',
      cobertura2: 'appeal_refund_pending',
      reembolso: 'completed',
      cobertura3: 'refund_already_registered',
      libroB: '1/53.00',
    })
  })

  it('S6e. una apelación aprobada y sin reembolsar no frena la reversión y se registra sin la 0310, con todo revertido y tras reaplicar', async () => {
    const seed = await seedPrepaidOrder()
    sembrados.push(seed)
    // Cada registro se deshace (SAVEPOINT): los tres momentos parten de la misma apelación pendiente.
    const registrar = (momento: string) =>
      [
        'savepoint s6e',
        COMO_ADMIN,
        registrarReembolso(seed, momento),
        devoluciones(seed, `${momento}Libro`),
        'rollback to savepoint s6e',
      ].join(';\n')
    const r = await sesion(
      [
        apelacionAprobada(seed),
        revertirTodo(ARCHIVO_0310),
        registrar('sin0310'),
        ...MIGRACIONES.slice(0, MIGRACIONES.indexOf(ARCHIVO_0310)).reverse().map(rollback),
        registrar('revertido'),
        aplicarTodo(),
        registrar('reaplicado'),
      ].join('\n;\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    expect(valores(r.lineas)).toEqual({
      sin0310: 'completed',
      sin0310Libro: '1/53.00',
      revertido: 'completed',
      revertidoLibro: '1/53.00',
      reaplicado: 'completed',
      reaplicadoLibro: '1/53.00',
    })
  })

  it('S7. sin su preimagen, el rollback de la 0307 se niega', async () => {
    const r = await sesion(
      [
        "delete from public.migration_preimages where migration = '0307';",
        rollback('0307_client_roles_lose_direct_writes_on_server_owned_tables'),
      ].join('\n;\n'),
    )
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain('No se revierte la 0307')
  })

  it('S8. con una confirmación que ya bloqueó su pedido, los rollbacks 0306 y 0303 la esperan, la cuentan y se niegan', async () => {
    for (const n of [ARCHIVO_0306, ARCHIVO_0303]) {
      const seed = await pagoUnicoAceptado()
      const { data: o } = await db.from('orders').select('short_id').eq('id', seed.orderId).single()
      // La sesión bloquea el pedido y se duerme 2 s SIN haber escrito (el ayudante la ve dormida en
      // este primer sueño); después confirma y vuelve a dormir 2 s antes de confirmar la transacción.
      const { terminado } = await sesionRetenida(
        `s8-${n.slice(0, 4)}`,
        `SELECT 1 FROM public.orders WHERE id = '${seed.orderId}' FOR UPDATE;
         SELECT pg_sleep(2);
         SELECT public.confirm_delivery_payment('${seed.orderId}', '${seed.userId}') IS NOT NULL;`,
      )
      const r = await sesion([antesDe(n), rollback(n)].join('\n;\n'))
      await terminado

      expect(r.code, `${n} debió esperar a la confirmación y negarse`).not.toBe(0)
      expect(r.stderr).toContain('No se revierte: 1 pago(s) único(s) confirmado(s) siguen vivos')
      expect(r.stderr).toContain(String(o?.short_id))
      expect(valores((await sesion(CONFIRM_SERVICE)).lineas).confirmService).toBe('true')

      // El pedido confirmado sigue vivo: fuera antes del siguiente rollback, o la guarda contaría dos.
      sembrados.splice(sembrados.indexOf(seed), 1)
      await limpiar(seed)
    }
  }, 60_000)

  it('S10. las guardas de los rollbacks 0306 y 0303 son el mismo texto y bloquean en EXCLUSIVE', () => {
    const g0306 = guardaDe(ARCHIVO_0306)
    const g0303 = guardaDe(ARCHIVO_0303)
    expect(g0306, 'el rollback 0306 no tiene los marcadores de la guarda').not.toBeNull()
    expect(g0303, 'el rollback 0303 no tiene los marcadores de la guarda').not.toBeNull()
    expect(g0303).toBe(g0306)
    expect(g0306).toContain('LOCK TABLE public.orders IN EXCLUSIVE MODE;')
  })

  it('S12. si la confirm_delivery_payment aplicada no tiene el interruptor, los rollbacks 0306 y 0303 se niegan sin cambiar nada', async () => {
    const sinInterruptor = confirmSinInterruptor()
    expect(sinInterruptor).not.toContain('payment_confirmation_disabled')
    const FN = [
      'advance_order',
      'handle_prepaid_refund_on_cancel',
      'delivery_payment_proof_next_attempt',
      'confirm_delivery_payment',
    ]
    for (const n of [ARCHIVO_0306, ARCHIVO_0303]) {
      // Como una base donde la CLI ya tenía registrada la 0302 vieja: la versión no cambia y la
      // 0302 editada nunca se aplicó. Todo dentro de la transacción del ensayo (termina en ROLLBACK).
      // El rollback corre en un SAVEPOINT para poder mirar después que no cambió nada.
      const r = await sesion(
        [
          sinInterruptor,
          antesDe(n),
          marca('antes'),
          funciones(FN),
          '\\set ON_ERROR_STOP off',
          'SAVEPOINT s12',
          rollback(n),
          'ROLLBACK TO SAVEPOINT s12',
          '\\set ON_ERROR_STOP on',
          marca('despues'),
          funciones(FN),
          CONFIRM_SERVICE,
        ].join('\n;\n'),
      )
      const t = tramos(r.lineas)
      expect(r.stderr, `${n} debió negarse`).toContain(
        'No se revierte: confirm_delivery_payment no tiene el interruptor de CAX-004',
      )
      expect(conEtiqueta(t.antes ?? [], 'FN')).toHaveLength(4)
      expect(conEtiqueta(t.despues ?? [], 'FN')).toEqual(conEtiqueta(t.antes ?? [], 'FN'))
      expect(valores(t.despues ?? []).confirmService).toBe('true')
    }
  })

  it.each([
    [ARCHIVO_0303, '0306'],
    [MIGRACIONES[0], '0306'],
  ])('S13. el rollback %s se niega con la %s todavía aplicada y no cambia nada', async (n, posterior) => {
    const FN = [
      'advance_order',
      'handle_prepaid_refund_on_cancel',
      'resolve_fraud_claim',
      'resolve_appeal',
      'register_appeal_refund',
      'confirm_delivery_payment',
      'reject_delivery_payment_proof',
      'register_delivery_payment_proof',
      'delivery_payment_proof_next_attempt',
    ]
    // ON_ERROR_ROLLBACK: si una sentencia falla, psql deshace solo esa y sigue con las demás del archivo. Así se
    // ve si algo de detrás de la guarda se aplicaría cuando ella se niega.
    const r = await sesion(
      [
        marca('antes'),
        funciones(FN),
        '\\set ON_ERROR_STOP off',
        '\\set ON_ERROR_ROLLBACK on',
        rollback(n),
        '\\set ON_ERROR_ROLLBACK off',
        '\\set ON_ERROR_STOP on',
        marca('despues'),
        funciones(FN),
      ].join('\n;\n'),
    )
    const t = tramos(r.lineas)
    expect(r.stderr).toContain(`No se revierte la ${n.slice(0, 4)}`)
    expect(r.stderr).toContain(`Revierte primero la ${posterior}`)
    expect(conEtiqueta(t.antes ?? [], 'FN')).toHaveLength(FN.length)
    expect(conEtiqueta(t.despues ?? [], 'FN')).toEqual(conEtiqueta(t.antes ?? [], 'FN'))
  })
})

describe('apagado del productor con el rollback de verdad (CAX-004)', () => {
  // Sin condición: si algo cortó la prueba a medias, la base vuelve a tener la 0306 y el interruptor.
  afterEach(async () => {
    await restaurarS9()
  })

  it('S9. con el rollback 0306 retenido, una confirmación autorizada que espera su bloqueo no confirma el pago', async () => {
    const seed = await pagoUnicoAceptado()
    const { data: antes } = await db
      .from('orders')
      .select('payment_verified_at,payment_proof_status')
      .eq('id', seed.orderId)
      .single()
    const instantaneaAntes = consulta(INSTANTANEA_S9)
    expect(instantaneaAntes.split(' ; ')).toHaveLength(4)

    try {
      // El rollback corre DE VERDAD (la sesión confirma) y se queda con su bloqueo 1 s + 2 s.
      const { terminado } = await sesionRetenida(
        'rb-0306',
        `SET client_encoding = 'UTF8';
${rollback(ARCHIVO_0306)}
SELECT pg_sleep(1);`,
      )
      // Por PostgREST, como `service_role`: pasa el control de permisos ahora, con el EXECUTE todavía
      // concedido (el REVOKE del rollback no está confirmado).
      const llamada = db
        .rpc('confirm_delivery_payment', {
          p_order_id: seed.orderId,
          p_actor_user_id: seed.userId,
        })
        .then((res) => res)

      let esperando = false
      for (let i = 0; i < 60 && !esperando; i++) {
        esperando =
          consulta(`select count(*) from pg_stat_activity
                     where wait_event_type = 'Lock' and query ilike '%confirm_delivery_payment%'
                       and pid <> pg_backend_pid()`) !== '0'
        if (!esperando) await espera(25)
      }
      const res = await llamada
      await terminado
      expect(esperando, 'la confirmación nunca quedó esperando un bloqueo').toBe(true)

      // La paró el control de dentro (P0001), no el de permisos (42501): estaba autorizada.
      expect(res.error?.code, JSON.stringify(res.error)).toBe('P0001')
      expect(res.error?.hint).toBe('payment_confirmation_disabled')

      const { data: despues } = await db
        .from('orders')
        .select('payment_verified_at,payment_proof_status')
        .eq('id', seed.orderId)
        .single()
      expect(despues?.payment_verified_at).toBeNull()
      expect(despues?.payment_proof_status).toBe(antes?.payment_proof_status)
      const { data: eventos } = await db
        .from('domain_events')
        .select('id')
        .eq('aggregate_id', seed.orderId)
        .eq('event_type', 'OrderPaymentConfirmed')
      expect(eventos ?? []).toHaveLength(0)
      const { data: bitacora } = await db
        .from('order_event_log')
        .select('id')
        .eq('order_id', seed.orderId)
        .eq('event_type', 'order.delivery_payment_confirmed')
      expect(bitacora ?? []).toHaveLength(0)

      // Con el rollback hecho, una llamada nueva ya no pasa el control de permisos.
      const nueva = await db.rpc('confirm_delivery_payment', {
        p_order_id: seed.orderId,
        p_actor_user_id: seed.userId,
      })
      expect(nueva.error?.code, JSON.stringify(nueva.error)).toBe('42501')
      // El texto exacto que `deliveryPaymentDomainError` reconoce como «confirmación apagada».
      expect(nueva.error?.message).toBe('permission denied for function confirm_delivery_payment')
    } finally {
      await restaurarS9()
      expect(
        consulta(INSTANTANEA_S9),
        'la restauración no dejó la base como estaba: corre `pnpm db:cycle`',
      ).toBe(instantaneaAntes)
    }
  }, 60_000)

  it('S11. hora punta: con otro escritor delante, el rollback 0306 en cola y la confirmación en cola detrás de él, la confirmación se niega', async () => {
    const seed = await pagoUnicoAceptado()
    const otro = await pagoUnicoAceptado()
    const instantaneaAntes = consulta(INSTANTANEA_S9)

    try {
      // T: otro escritor de `orders` retiene ROW EXCLUSIVE unos 5 s (3 s suyos + 2 s del ayudante).
      const { terminado: escritor } = await sesionRetenida(
        's11-T',
        `UPDATE public.orders SET customer_phone = customer_phone WHERE id = '${otro.orderId}';
         SELECT pg_sleep(3);`,
      )
      // R: el rollback 0306 real (confirma). Su EXCLUSIVE choca con el ROW EXCLUSIVE de T: queda en cola.
      const rb = sesionQueConfirma(`SET application_name = 's11-R';\n${rollback(ARCHIVO_0306)}`)
      expect(
        await esperandoBloqueo(`application_name = 's11-R'`),
        'el rollback nunca quedó en cola detrás del otro escritor',
      ).toBe(true)

      // P: confirmación autorizada por PostgREST (el REVOKE de R no está confirmado). Su ROW SHARE choca
      // con el EXCLUSIVE que R tiene pedido: queda en cola detrás de R.
      const llamada = db
        .rpc('confirm_delivery_payment', {
          p_order_id: seed.orderId,
          p_actor_user_id: seed.userId,
        })
        .then((res) => res)
      // El texto del rollback también nombra la función: se excluye a R.
      expect(
        await esperandoBloqueo(
          `application_name <> 's11-R' and query ilike '%confirm_delivery_payment%'`,
        ),
        'la confirmación nunca quedó en cola',
      ).toBe(true)

      const [res, r] = await Promise.all([llamada, rb])
      await escritor

      expect(r.code, r.stderr).toBe(0)
      expect(res.error?.code, JSON.stringify(res.error)).toBe('P0001')
      expect(res.error?.hint).toBe('payment_confirmation_disabled')
      const { data: despues } = await db
        .from('orders')
        .select('payment_verified_at')
        .eq('id', seed.orderId)
        .single()
      expect(despues?.payment_verified_at).toBeNull()
      const { data: eventos } = await db
        .from('domain_events')
        .select('id')
        .eq('aggregate_id', seed.orderId)
        .eq('event_type', 'OrderPaymentConfirmed')
      expect(eventos ?? []).toHaveLength(0)
    } finally {
      await restaurarS9()
      expect(
        consulta(INSTANTANEA_S9),
        'la restauración no dejó la base como estaba: corre `pnpm db:cycle`',
      ).toBe(instantaneaAntes)
    }
  }, 60_000)

  it('S14. revertido de verdad y con la cobertura en vuelo, cancelar el prepago la espera y no carga otra devolución', async () => {
    const seed = await seedPrepaidOrder()
    sembrados.push(seed)
    const { error: errVerificar } = await db
      .from('orders')
      .update({
        status: 'preparing',
        payment_proof_status: 'verified',
        payment_verified_at: new Date().toISOString(),
      })
      .eq('id', seed.orderId)
    expect(errVerificar).toBeNull()
    const { data: claim, error: errClaim } = await db.rpc('create_fraud_claim', {
      p_order_id: seed.orderId,
      p_business_user_id: seed.userId,
      p_amount: 53,
      p_reason: 'S14',
    })
    expect(errClaim).toBeNull()

    try {
      const rb = await sesionQueConfirma(
        [ARCHIVO_0310, MIGRACIONES[7] as string, ARCHIVO_0306].map(rollback).join('\n;\n'),
      )
      expect(rb.code, rb.stderr).toBe(0)

      const { terminado } = await sesionRetenida(
        's14',
        `SELECT public.resolve_fraud_claim('${(claim as { id: string }).id}', '${seed.userId}', true, NULL) IS NOT NULL;`,
      )
      const r = await db.rpc('advance_order', {
        p_order_id: seed.orderId,
        p_actor_user_id: seed.userId,
        p_actor_role: 'business',
        p_action: 'cancel',
        p_params: { reason: 'business_cancelled', cancelReasonDetail: 'other' },
      })
      await terminado
      expect(r.error, JSON.stringify(r.error)).toBeNull()

      const { data: cargos } = await db
        .from('business_charges')
        .select('amount')
        .eq('order_id', seed.orderId)
        .eq('charge_type', 'refund_charge')
      expect((cargos ?? []).map((c) => Number(c.amount))).toEqual([53])
      const { data: revisiones } = await db
        .from('reports')
        .select('status')
        .eq('order_id', seed.orderId)
        .eq('type', 'prepay_refund_review')
      expect(revisiones).toEqual([{ status: 'open' }])
    } finally {
      // Los rollbacks de la 0310 y la 0309 no cambian nada; si un día lo hicieran, la base compartida vuelve igual.
      expect((await sesionQueConfirma(migracion(ARCHIVO_0310))).code).toBe(0)
      await restaurarS9()
    }
  }, 60_000)
})
