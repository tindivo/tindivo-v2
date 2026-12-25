#!/usr/bin/env node
/**
 * Revertir y recuperar las migraciones 0302–0311 de la versión final, por la CLI (CAX-A2-005).
 * Procedimiento: Docs/operacion/revertir-la-version-final.md.
 *
 *   node scripts/version-final-recuperacion.mjs armar revertir 0312    escribe supabase/migrations/0312_….sql
 *   node scripts/version-final-recuperacion.mjs armar recuperar 0313   escribe supabase/migrations/0313_….sql
 *   node scripts/db-lock.mjs run -- node scripts/version-final-recuperacion.mjs ensayar
 *
 * Por qué un archivo y no diez: la CLI aplica cada archivo en su propia transacción. Con las migraciones sueltas,
 * entre la 0302 y la 0306 la confirmación del pago único ya funciona y sus protecciones todavía no. En un solo archivo,
 * o entra todo o no entra nada, y el permiso de confirmar es lo último.
 *
 * `armar` solo escribe un archivo local; no toca ninguna base. Se niega si una migración posterior a la 0311 nombra algo
 * que el archivo repondría: podría pisarlo sin avisar. `ensayar` usa la base LOCAL en la 0311, bajo candado, y la deja
 * con dos migraciones de más: después hay que correr `pnpm db:cycle`. Va antes de `armar` y no cubre lo posterior.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertDbLock } from './db-lock-guard.mjs'

const SUPABASE = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase')
const NUMEROS = Array.from({ length: 10 }, (_, i) => String(302 + i).padStart(4, '0'))
const NOMBRE = { revertir: 'se_revierte_la_version_final', recuperar: 'vuelve_la_version_final' }
const ENCENDER =
  'GRANT EXECUTE ON FUNCTION public.confirm_delivery_payment(uuid, uuid) TO service_role;'

/** El SQL de un modo, sin mirar qué hay después de la 0311. @param {'revertir' | 'recuperar'} modo */
function componer(modo) {
  const carpeta = join(SUPABASE, modo === 'revertir' ? 'rollbacks' : 'migrations')
  const archivos = readdirSync(carpeta)
  const numeros = modo === 'revertir' ? [...NUMEROS].reverse() : NUMEROS
  const partes = numeros.map((n) => {
    const nombre = archivos.filter((a) => a.startsWith(`${n}_`))
    if (nombre.length !== 1) throw new Error(`se esperaba un archivo ${n}_ en ${carpeta}`)
    const sql = readFileSync(join(carpeta, nombre[0]), 'utf8')
    // Un BEGIN/COMMIT propio partiría la transacción de la CLI y dejaría la mitad aplicada.
    if (/^\s*(begin|commit|rollback|start\s+transaction|end)\s*;/im.test(sinCuerpos(sql))) {
      throw new Error(`${nombre[0]} abre o cierra su propia transacción`)
    }
    return `-- >>> ${nombre[0]}\n${sql}\n;\n`
  })
  const cabecera = `-- Generado por scripts/version-final-recuperacion.mjs (armar ${modo}). No se edita a mano.\n`
  const final =
    modo === 'recuperar'
      ? `-- >>> Lo último: se enciende la confirmación del pago único, con todas sus protecciones ya puestas.\n${ENCENDER}\n`
      : ''
  return cabecera + partes.join('\n') + final
}

/** Las funciones de `public` y las restricciones que un SQL crea, cambia o quita, también dentro de un `EXECUTE $ddl$`. */
function loQueDefine(sql) {
  const definicion =
    /\b(?:(?:create(?:\s+or\s+replace)?|alter|drop)\s+(?:function|procedure|routine)|(?:add|drop)\s+constraint)\s+(?:if\s+exists\s+)?(?:"?public"?\s*\.\s*)?"?(\w+)/gi
  const limpio = sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '')
  // `pg_temp.f()` es una función de usar y tirar del rollback de la 0307; `pg_temp` sale en cualquier `search_path`.
  return new Set([...limpio.matchAll(definicion)].map((m) => m[1].toLowerCase()).filter((n) => n !== 'pg_temp'))
}

/**
 * El SQL de un modo, o un error si una migración posterior a la 0311 nombra algo de lo que repone, aunque sea en un
 * comentario: hay demasiadas formas de cambiar una función (listas, `EXECUTE format`, permisos) para reconocerlas todas,
 * y una falsa alarma solo obliga a mirar. Los archivos que armó este mismo script no cuentan, si nadie los retocó.
 * @param {'revertir' | 'recuperar'} modo
 * @param {string[]} revisadas números de migraciones que una persona ya miró y no se pisan; quedan escritos en el archivo
 */
export function armar(modo, raiz = SUPABASE, revisadas = []) {
  const sql = componer(modo)
  const repone = [...loQueDefine(sql)]
  const sinCr = (texto) => texto.replace(/\r\n/g, '\n').replace(/^-- Revisadas a mano: .*\n/, '')
  const propios = Object.keys(NOMBRE).map((m) => sinCr(componer(m)))
  const choques = readdirSync(join(raiz, 'migrations'))
    .filter((a) => /^\d+_.*\.sql$/.test(a) && a.slice(0, 4) > NUMEROS.at(-1))
    .filter((a) => !revisadas.includes(a.slice(0, 4)))
    .flatMap((a) => {
      const posterior = readFileSync(join(raiz, 'migrations', a), 'utf8')
      if (propios.includes(sinCr(posterior))) return []
      return repone.filter((f) => new RegExp(`\\b${f}\\b`, 'i').test(posterior)).map((f) => `${f} (${a})`)
    })
  if (choques.length > 0) {
    throw new Error(
      `no se arma «${modo}»: repondría algo que nombra una migración posterior a la 0311: ${choques.join(', ')}. ` +
        'Mírala: si solo la menciona, repite con `--revisada <número>`; si la cambia, decide qué versión debe quedar y ' +
        'escribe esa migración a mano.',
    )
  }
  return revisadas.length > 0 ? `-- Revisadas a mano: ${revisadas.join(', ')}\n${sql}` : sql
}

/** Quita comentarios de línea y cuerpos entre `$etiqueta$`, donde un `END;` es de PL/pgSQL. */
function sinCuerpos(sql) {
  return sql.replace(/--[^\n]*/g, '').replace(/(\$[a-z_]*\$)[\s\S]*?\1/gi, '')
}

function escribir(modo, numero, raiz = SUPABASE, revisadas = []) {
  if (!NOMBRE[modo] || !/^\d{4}$/.test(numero ?? '')) {
    throw new Error('uso: armar <revertir|recuperar> <número de 4 cifras> [--revisada <número>]…')
  }
  const carpeta = join(raiz, 'migrations')
  const ultima = readdirSync(carpeta).sort().at(-1).slice(0, 4)
  if (numero <= ultima) throw new Error(`${numero} no es posterior a la última migración (${ultima})`)
  const destino = join(carpeta, `${numero}_${NOMBRE[modo]}.sql`)
  writeFileSync(destino, armar(modo, raiz, revisadas))
  return destino
}

// ── Ensayo local ─────────────────────────────────────────────────────────────
const CONTENEDOR = 'supabase_db_zpnipajgwfthxhdtzhly'
const PSQL = ['exec', '-i', CONTENEDOR, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At']
const consulta = (sql) =>
  execFileSync('docker', [...PSQL, '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' })
    .trim()
    .split(/\r?\n/)

/** Todo lo que la versión final define: funciones, permisos, configuración y el ámbito de las claves. */
const FOTO = `
  select 'FN|' || p.oid::regprocedure || '|' || md5(p.prosrc || p.prosecdef || coalesce(p.proconfig::text, '')) || '|' ||
         coalesce((select string_agg(a.grantee::regrole || ':' || a.privilege_type, ',' order by a.grantee::regrole::text)
                     from aclexplode(p.proacl) a where a.grantee <> 0), '')
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' order by 1;
  select 'ACL|' || c.oid::regclass || '|' || string_agg(a.grantee::regrole || ':' || a.privilege_type, ','
           order by a.grantee::regrole::text, a.privilege_type)
    from pg_class c, aclexplode(c.relacl) a
   where c.relnamespace = 'public'::regnamespace and a.grantee <> 0 group by c.oid order by 1;
  select 'DEF|' || string_agg(a.grantee::regrole || ':' || a.privilege_type, ','
           order by a.grantee::regrole::text, a.privilege_type)
    from pg_default_acl d, aclexplode(d.defaclacl) a
   where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype = 'r';
  select 'CFG|' || key || '|' || value from public.app_settings
   where key in ('timers', 'payment_block_window_hours') order by 1;
  select 'CHK|' || pg_get_constraintdef(oid) from pg_constraint where conname = 'creation_idempotency_scope_check';
  select 'CLAVE|' || key || '|' || request_hash from public.creation_idempotency where request_hash = 'ensayo-0311';
  select 'SALDO|' || md5(string_agg(id || ':' || balance_due, ',' order by id)) from public.businesses;`
const foto = () => consulta(FOTO)
const version = () => consulta('select max(version) from supabase_migrations.schema_migrations')[0]
const firma = (f, nombre) => f.filter((l) => l.startsWith(`FN|${nombre}(`))

function comprobar(titulo, bien, detalle = '') {
  console.log(`${bien ? '✓' : '✗'} ${titulo}`)
  if (!bien) throw new Error(`${titulo}\n${detalle}`)
}
function iguales(titulo, a, b) {
  const distintas = [...a.filter((l) => !b.includes(l)), ...b.filter((l) => !a.includes(l))]
  comprobar(titulo, distintas.length === 0, distintas.join('\n'))
}

async function ensayar() {
  assertDbLock()
  comprobar('la base local está en la 0311', version() === '0311', version())
  // Con uno vivo la reversión se niega, como debe: suele ser el resto de una corrida de tests interrumpida.
  const vivos = consulta(`select short_id from public.orders where payment_intent = 'pending_yape'
    and payment_verified_at is not null and status not in ('delivered', 'cancelled');`).filter(Boolean)
  comprobar('no hay pagos únicos confirmados vivos', vivos.length === 0, vivos.join(', '))

  // Copia aparte: los dos archivos del ensayo nunca entran al repo.
  const raiz = mkdtempSync(join(tmpdir(), 'tindivo-recuperacion-'))
  const copia = join(raiz, 'supabase')
  mkdirSync(copia)
  for (const f of ['config.toml', 'migrations', 'templates']) {
    if (existsSync(join(SUPABASE, f))) cpSync(join(SUPABASE, f), join(copia, f), { recursive: true })
  }
  // Solo hasta la 0311, donde está la base: con la 0312 ya armada en el repo, el ensayo no podría escribir la suya.
  for (const a of readdirSync(join(copia, 'migrations'))) {
    if (/^\d{4}_/.test(a) && a.slice(0, 4) > NUMEROS.at(-1)) rmSync(join(copia, 'migrations', a))
  }
  // `supabase-go` y no `supabase`: en la CLI 2.109.1 `migration up` tiene su propio motor, y `db push` delega en
  // `supabase-go`. Con este, el archivo se aplica en local como lo aplicaría un push.
  const aplicar = () => {
    const r = spawnSync('supabase-go migration up --local', { cwd: raiz, shell: true, encoding: 'utf8' })
    return { code: r.status, salida: `${r.stdout}\n${r.stderr}` }
  }

  try {
    consulta(`insert into public.creation_idempotency (user_id, scope, key, request_hash, response)
      select user_id, 'create_manual_order', gen_random_uuid(), 'ensayo-0311', '{}' from public.businesses
       where user_id is not null limit 1;`)
    const antes = foto()

    console.log('\nRevertir')
    escribir('revertir', '0312', copia)
    // `orders` tomada más tiempo del que espera el rollback (10 s), contando lo que tarda la CLI en arrancar.
    const retiene = spawn('docker', PSQL, { stdio: ['pipe', 'ignore', 'ignore'] })
    const soltado = new Promise((r) => retiene.on('close', r))
    retiene.stdin.end('begin; lock table public.orders in row share mode; select pg_sleep(45); rollback;\n')
    await new Promise((r) => setTimeout(r, 1500))
    let r = aplicar()
    comprobar('con `orders` ocupada, falla por su límite de espera', r.code !== 0 && /55P03|lock timeout/.test(r.salida), r.salida)
    iguales('y no cambió nada', antes, foto())
    comprobar('ni registró la versión', version() === '0311')
    await soltado
    r = aplicar()
    comprobar('libre, la reversión entra', r.code === 0, r.salida)
    comprobar('y queda registrada', version() === '0312')
    const revertida = foto()
    comprobar('la confirmación del pago único ya no existe', firma(revertida, 'confirm_delivery_payment').length === 0)
    comprobar('la creación manual con clave ya no existe', firma(revertida, 'create_manual_order_idempotently').length === 0)
    for (const f of ['handle_prepaid_refund_on_cancel', 'resolve_appeal', 'register_appeal_refund', 'resolve_fraud_claim']) {
      iguales(`se conserva ${f}`, firma(antes, f), firma(revertida, f))
    }
    iguales('se conservan las claves de pedidos manuales', antes.filter((l) => l.startsWith('CLAVE|')), revertida.filter((l) => l.startsWith('CLAVE|')))

    console.log('\nRecuperar')
    const recuperacion = escribir('recuperar', '0313', copia)
    const buena = readFileSync(recuperacion, 'utf8')
    writeFileSync(recuperacion, `${buena}\ndo $$ begin raise exception 'fallo inducido'; end $$;\n`)
    r = aplicar()
    comprobar('con un fallo en la última línea, no entra', r.code !== 0 && /fallo inducido/.test(r.salida), r.salida)
    iguales('y todo sigue revertido, con la confirmación apagada', revertida, foto())
    comprobar('ni registró la versión', version() === '0312')
    writeFileSync(recuperacion, buena)
    r = aplicar()
    comprobar('sin el fallo, la recuperación entra', r.code === 0, r.salida)
    comprobar('y queda registrada', version() === '0313')
    const recuperada = foto()
    iguales('la base vuelve a estar igual: funciones, permisos, configuración, claves y saldos', antes, recuperada)
    comprobar('service_role puede confirmar el pago', /service_role:EXECUTE/.test(firma(recuperada, 'confirm_delivery_payment')[0] ?? ''))
    console.log('\nEnsayo completo. Corre `pnpm db:cycle` para dejar la base local en la 0311.')
  } finally {
    rmSync(raiz, { recursive: true, force: true })
  }
}

// Importado por sus pruebas no ejecuta nada.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [orden, modo, numero, ...resto] = process.argv.slice(2)
  const revisadas = resto.filter((r) => r !== '--revisada')
  const pares = resto.every((r, i) => (i % 2 === 0 ? r === '--revisada' : /^\d{4}$/.test(r)))
  if (orden === 'armar' && pares && resto.length % 2 === 0) {
    console.log(escribir(modo, numero, SUPABASE, revisadas))
  }
  else if (orden === 'ensayar') await ensayar()
  else {
    console.error('uso: armar <revertir|recuperar> <número> [--revisada <número>]… | ensayar')
    process.exit(64)
  }
}
