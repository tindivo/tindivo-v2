#!/usr/bin/env node
/**
 * Apagar, revertir, recuperar y encender la versión final (migraciones 0302–0311) por la CLI (CAX-A2-005).
 * Procedimiento: Docs/operacion/revertir-la-version-final.md.
 *
 *   node scripts/version-final-recuperacion.mjs armar apagar <n>      escribe supabase/migrations/<n>_….sql
 *   node scripts/version-final-recuperacion.mjs armar revertir <n+1>
 *   node scripts/version-final-recuperacion.mjs armar recuperar <n+2>
 *   node scripts/version-final-recuperacion.mjs armar encender <n+3> --motorizados-renovados --recuperada <n+2>
 *   node scripts/db-lock.mjs run -- node scripts/version-final-recuperacion.mjs ensayar --log ensayo.log
 *
 * Por qué un archivo y no diez: la CLI aplica cada archivo en su propia transacción. Con las migraciones sueltas,
 * entre la 0302 y la 0306 la confirmación del pago único ya funciona y sus protecciones todavía no. En un solo archivo,
 * o entra todo o no entra nada.
 *
 * Por qué encender va aparte (CAX-A2-007): recuperar termina con la confirmación APAGADA. Una pestaña del panel abierta
 * desde antes de revertir podría confirmar en cuanto la base lo permita, y un motorizado con la app vieja abierta
 * cobraría otra vez ese pago. `encender` es el último paso, cuando todos los motorizados ya renovaron la suya; hasta
 * entonces la base se niega, venga de donde venga la petición. `apagar` es lo mismo a la ida. Un `db push` aplica todo lo
 * pendiente: para que `encender` no entre junto a `recuperar`, no se escribe sin `--motorizados-renovados` ni sin
 * `--recuperada <número>`: quien lo corre dice que ya comprobó las dos cosas.
 *
 * `armar` solo escribe un archivo local; no toca ninguna base. Se niega mientras haya una migración posterior a la 0311,
 * o con un número anterior que estaba libre, que nadie haya declarado revisada (en `YA_REVISADAS` o con `--revisada`): el
 * archivo repone funciones, restricciones, configuración y permisos, y podría pisarla sin avisar. `ensayar` usa la base
 * LOCAL en la última migración del repo, bajo candado, y la deja con cuatro migraciones de más: después hay que correr
 * `pnpm db:cycle`. Va antes de `armar`.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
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
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertDbLock } from './db-lock-guard.mjs'

const SUPABASE = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase')
const NUMEROS = Array.from({ length: 10 }, (_, i) => String(302 + i).padStart(4, '0'))
/**
 * Números hasta la 0311 que este repo no usaba al escribir el script (los tienen ramas sin fusionar: 0294, 0296–0300…).
 * Una migración que llegue con uno de estos es nueva aunque su número sea bajo, y puede no estar aplicada.
 */
const HUECOS = ['0091', '0257', '0288', '0289', '0294', '0296', '0297', '0298', '0299', '0300']
/**
 * Posteriores a la 0311 que ya se miraron en este repo y no tocan nada de lo que se repone: ninguna función,
 * restricción, ajuste ni permiso. Se quedan puestas al revertir y al recuperar. Van con su huella (sha256 del archivo,
 * con saltos LF): si alguien cambia el archivo, vuelve a pedirse.
 */
const YA_REVISADAS = {
  // Ata los registros de avisos a su sesión (`session_id`) y rehace `register_push_device`. La API de esta entrega, que no se baja, la necesita.
  '0312_a_push_registration_ends_with_its_session.sql': '653b07f508a4ced12b4180aa8830347bcce59df7d0e72da20a7a9605c0cd0484',
  // Rehace `apply_order_transfer` y `driver_courier_step`, que nada de lo repuesto define. La API de esta entrega, que no se baja, usa la segunda.
  '0313_a_stale_release_does_not_fit_another_trip.sql': '2589f3810b8ccb21a2ee7ba1a9be609b8921e2d60e41ab82bbc2f80cafe43035',
  // Rehace cuatro funciones de la purga por plazo, que nada de lo repuesto define. Lee `business_charges`; no escribe dinero.
  '0314_retention_waits_for_open_money.sql': '2f52ef724e5dbf32ae0ba1c10b7f1c501f651561ee47a9d22f1adf2681e09625',
  // Un trigger propio en `auth.sessions` sobre los registros de avisos sin sesión.
  '0315_a_signed_out_account_keeps_no_push.sql': '5b9cf9ad6075965febeb1044bfd48e7fb9f2b39505ae37650e5f1dc4343a554d',
  // Rehace `create_order_idempotently`, que nada de lo repuesto define: compara el total confirmado antes de dar el pedido por creado. Redondea `delivery_bands`, que tampoco se repone.
  '0316_an_order_is_born_only_at_the_confirmed_total.sql': '0a3e04ca9cad83534e58eaaa8c1bd7c62bf289efef4a6114e56028bcb99f4099',
  // Rehace la purga de cuentas borradas y dos funciones de la 0314, que nada de lo repuesto define. Lee `business_charges`; no escribe dinero.
  '0317_a_deleted_accounts_proof_waits_for_open_money.sql': 'eb1c96b32e6d48930c8f2657c2d3ad37b617da9e21b3147fa1f6a15f00ace6e0',
}
const NOMBRE = {
  apagar: 'se_apaga_la_confirmacion_del_pago',
  revertir: 'se_revierte_la_version_final',
  recuperar: 'vuelve_la_version_final',
  encender: 'se_enciende_la_confirmacion_del_pago',
}
const CONFIRMAR = 'EXECUTE ON FUNCTION public.confirm_delivery_payment(uuid, uuid)'
/** Mientras el archivo espera un bloqueo, los pedidos nuevos hacen cola detrás: la base lo corta sola. */
const LIMITES = `do $limites$
begin
  perform set_config('lock_timeout', '10s', true);
  -- Todo el archivo, esperas incluidas: al cumplirse, Postgres corta la conexión y no queda nada a medias.
  perform set_config('transaction_timeout', '30s', true);
end
$limites$;
`
const APAGAR = `REVOKE ${CONFIRMAR} FROM service_role;\n`
const ENCENDER = `do $protegida$
begin
  -- La 0306 completa: sin ella, la entrega volvería a cobrar el pago confirmado y la cancelación no lo devolvería.
  if not exists (select 1 from pg_proc p
                  where p.oid = to_regprocedure('public.delivery_payment_proof_next_attempt(uuid,uuid)')
                    and position('proof_in_review' in p.prosrc) > 0) then
    raise exception 'No se enciende la confirmación del pago: la 0306 no está aplicada. Primero se recupera la versión final.';
  end if;
end
$protegida$;
GRANT ${CONFIRMAR} TO service_role;
`

/**
 * El SQL de un modo, sin mirar qué hay después de la 0311.
 * @param {'apagar' | 'revertir' | 'recuperar' | 'encender'} modo
 */
function componer(modo) {
  const cabecera = `-- Generado por scripts/version-final-recuperacion.mjs (armar ${modo}). No se edita a mano.\n${LIMITES}\n`
  if (modo === 'apagar') return cabecera + APAGAR
  if (modo === 'encender') return cabecera + ENCENDER
  const carpeta = join(SUPABASE, modo === 'revertir' ? 'rollbacks' : 'migrations')
  const archivos = readdirSync(carpeta)
  // La 0311 no se revierte: solo añade, y sin su función la API nueva, que se queda puesta, no crea pedidos manuales.
  const numeros = modo === 'revertir' ? NUMEROS.slice(0, -1).reverse() : NUMEROS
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
  const final =
    modo === 'recuperar'
      ? `-- >>> Lo último: la confirmación del pago único queda APAGADA hasta el paso \`encender\`.\n${APAGAR}`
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
/** Además de funciones y restricciones, los dos archivos grandes reponen esto: relojes, ventana y permisos de tablas. */
const TAMBIEN_REPONE = ['app_settings', 'timers', 'validationMinutes', 'payment_block_window_hours', 'grant', 'revoke', 'privileges']

/**
 * El SQL de un modo, o un error si hay una migración posterior a la 0311 que nadie declaró revisada. Se piden TODAS, no
 * solo las que nombran algo de lo que se repone (CAX-B-008): una configuración, un permiso o una tabla nueva se pueden
 * cambiar de formas que ningún texto delata, y mirar de más solo cuesta mirar. Las coincidencias salen en el mensaje para
 * saber por dónde empezar. No cuentan las de `YA_REVISADAS` ni los archivos que armó este script, si nadie los retocó. `apagar` no lo
 * comprueba: solo quita un permiso y tiene que poder salir ya.
 * @param {'apagar' | 'revertir' | 'recuperar' | 'encender'} modo
 * `encender` tampoco sale con la base sin recuperar: `db push` aplicaría los dos archivos seguidos, antes de que nadie
 * comprobara a los motorizados. Que `recuperar` ya está aplicada no se ve desde aquí: quien lo comprobó da su número.
 * @param {string[]} revisadas números de migraciones que una persona ya miró y no se pisan; quedan escritos en el archivo
 * @param {string} [recuperada] número de la migración `recuperar` que una persona ya vio aplicada en el remoto
 */
export function armar(modo, raiz = SUPABASE, revisadas = [], recuperada = undefined) {
  const sql = componer(modo)
  if (modo === 'apagar') return sql
  if (modo === 'encender') exigirRecuperada(raiz, recuperada)
  const repone = [...loQueDefine(sql), 'confirm_delivery_payment', ...TAMBIEN_REPONE]
  const sinCr = (texto) => texto.replace(/\r\n/g, '\n').replace(/^-- Revisadas a mano: .*\n/, '')
  const propios = Object.keys(NOMBRE).map((m) => sinCr(componer(m)))
  const pendientes = readdirSync(join(raiz, 'migrations'))
    .filter((a) => /^\d+_.*\.sql$/.test(a) && (a.slice(0, 4) > NUMEROS.at(-1) || HUECOS.includes(a.slice(0, 4))))
    .filter((a) => !revisadas.includes(a.slice(0, 4)))
    .flatMap((a) => {
      const posterior = readFileSync(join(raiz, 'migrations', a), 'utf8')
      if (propios.includes(sinCr(posterior)) || YA_REVISADAS[a] === huella(posterior)) return []
      const nombra = [...new Set(repone)].filter((f) => new RegExp(`\\b${f}\\b`, 'i').test(posterior))
      return `${a} (${nombra.length > 0 ? `nombra ${nombra.join(', ')}` : 'no nombra nada de lo que se repone'})`
    })
  if (pendientes.length > 0) {
    throw new Error(
      `no se arma «${modo}»: hay migraciones posteriores a la 0311, o con un número anterior que estaba libre, sin revisar: ${pendientes.join('; ')}. ` +
        'Mira en cada una si cambia una función, una restricción, un ajuste de `app_settings` o el permiso de una tabla ' +
        'que este archivo repone. Si no, repite con `--revisada <número>` por cada una; si lo cambia, decide qué versión ' +
        'debe quedar y escribe esa migración a mano.',
    )
  }
  return revisadas.length > 0 ? `-- Revisadas a mano: ${revisadas.join(', ')}\n${sql}` : sql
}

const huella = (sql) => createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex')

/** El último archivo de la carpeta que armó este script con ese modo; `undefined` si no hay. */
function armada(raiz, modo) {
  const marca = `-- Generado por scripts/version-final-recuperacion.mjs (armar ${modo}).`
  return readdirSync(join(raiz, 'migrations'))
    .filter((a) => /^\d{4}_.*\.sql$/.test(a) && readFileSync(join(raiz, 'migrations', a), 'utf8').includes(marca))
    .map((a) => a.slice(0, 4))
    .sort()
    .at(-1)
}

function exigirRecuperada(raiz, recuperada) {
  const revertir = armada(raiz, 'revertir')
  const recuperar = armada(raiz, 'recuperar')
  if (revertir && !(recuperar > revertir)) {
    throw new Error(
      `no se arma «encender»: la ${revertir} revierte la versión final y ninguna posterior la recupera. ` +
        'Primero va `armar recuperar`, en su propio push.',
    )
  }
  if (recuperar && recuperada !== recuperar) {
    throw new Error(
      `no se arma «encender»: falta decir que la ${recuperar} (recuperar) ya está aplicada. Si no lo está, el mismo push ` +
        'aplicaría las dos seguidas. Compruébalo con `supabase migration list` (tiene que salir en la columna del remoto) ' +
        `y repite con \`--recuperada ${recuperar}\`.`,
    )
  }
  // Un `encender` viejo sin aplicar saldría en el mismo push que el nuevo, o antes que la migración que lo hizo esperar.
  const encender = armada(raiz, 'encender')
  const apagada = [armada(raiz, 'apagar'), recuperar].filter(Boolean).sort().at(-1)
  if (encender && !(apagada > encender)) {
    throw new Error(
      `no se arma «encender»: ya está la ${encender} (encender), y nada la apaga después. Si no se aplicó, bórrala en un commit ` +
        '(`git rm`) y repite. Si ya se aplicó, no hace falta otra.',
    )
  }
}

/** Quita comentarios de línea y cuerpos entre `$etiqueta$`, donde un `END;` es de PL/pgSQL. */
function sinCuerpos(sql) {
  return sql.replace(/--[^\n]*/g, '').replace(/(\$[a-z_]*\$)[\s\S]*?\1/gi, '')
}

function escribir(modo, numero, raiz = SUPABASE, revisadas = [], recuperada = undefined) {
  if (!NOMBRE[modo] || !/^\d{4}$/.test(numero ?? '')) {
    throw new Error(`uso: armar <${Object.keys(NOMBRE).join('|')}> <número de 4 cifras> [--revisada <número>]…`)
  }
  const carpeta = join(raiz, 'migrations')
  const ultima = readdirSync(carpeta).sort().at(-1).slice(0, 4)
  if (numero <= ultima) throw new Error(`${numero} no es posterior a la última migración (${ultima})`)
  const destino = join(carpeta, `${numero}_${NOMBRE[modo]}.sql`)
  writeFileSync(destino, armar(modo, raiz, revisadas, recuperada))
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

/** Todo lo que se ve se guarda también en el registro (`--log`): es la evidencia que se adjunta. */
let registro = null
function decir(texto) {
  console.log(texto)
  if (registro) appendFileSync(registro, `${texto}\n`)
}
function comprobar(titulo, bien, detalle = '') {
  decir(`${bien ? '✓' : '✗'} ${titulo}`)
  if (!bien) throw new Error(`${titulo}\n${detalle}`)
}
function iguales(titulo, a, b) {
  const distintas = [...a.filter((l) => !b.includes(l)), ...b.filter((l) => !a.includes(l))]
  comprobar(titulo, distintas.length === 0, distintas.join('\n'))
}
const comando = (programa, args) =>
  execFileSync(programa, args, { cwd: SUPABASE, encoding: 'utf8', shell: programa === 'supabase-go' }).trim()

async function ensayar() {
  assertDbLock()
  const sucio = comando('git', ['status', '--porcelain', '--', '.', '../scripts'])
  decir(`Ensayo de apagar, revertir, recuperar y encender la versión final · ${new Date().toISOString()}`)
  decir(`commit ${comando('git', ['rev-parse', 'HEAD'])}`)
  decir(`supabase/ y scripts/ ${sucio ? `CON CAMBIOS SIN CONFIRMAR:\n${sucio}` : 'sin cambios respecto de ese commit'}`)
  decir(consulta('select version()')[0])
  decir(`supabase-go ${comando('supabase-go', ['--version']).split(/\r?\n/)[0]} · node ${process.version}`)
  for (const modo of Object.keys(NOMBRE)) {
    decir(`sha256 ${createHash('sha256').update(componer(modo)).digest('hex')} ${modo}`)
  }
  decir('')
  const deEsteScript = (a) =>
    readFileSync(join(SUPABASE, 'migrations', a), 'utf8').includes('-- Generado por scripts/version-final-recuperacion.mjs')
  const armadas = readdirSync(join(SUPABASE, 'migrations')).filter((a) => /^\d{4}_.*\.sql$/.test(a) && deEsteScript(a))
  const ultima = readdirSync(join(SUPABASE, 'migrations'))
    .filter((a) => /^\d{4}_.*\.sql$/.test(a) && !armadas.includes(a))
    .map((a) => a.slice(0, 4))
    .sort()
    .at(-1)
  const [N_APAGAR, N_REVERTIR, N_RECUPERAR, N_ENCENDER] = [1, 2, 3, 4].map((n) => String(Number(ultima) + n).padStart(4, '0'))
  comprobar(`la base local está en la ${ultima}, la última del repo`, version() === ultima, version())
  // Con uno vivo la reversión se niega, como debe: suele ser el resto de una corrida de tests interrumpida.
  const vivos = consulta(`select short_id from public.orders where payment_intent = 'pending_yape'
    and payment_verified_at is not null and status not in ('delivered', 'cancelled');`).filter(Boolean)
  comprobar('no hay pagos únicos confirmados vivos', vivos.length === 0, vivos.join(', '))

  // Copia aparte: los archivos del ensayo nunca entran al repo.
  const raiz = mkdtempSync(join(tmpdir(), 'tindivo-recuperacion-'))
  const copia = join(raiz, 'supabase')
  mkdirSync(copia)
  for (const f of ['config.toml', 'migrations', 'templates']) {
    if (existsSync(join(SUPABASE, f))) cpSync(join(SUPABASE, f), join(copia, f), { recursive: true })
  }
  // Sin los archivos que este script ya hubiera dejado en el repo: el ensayo escribe los suyos.
  for (const a of armadas) rmSync(join(copia, 'migrations', a))
  // `supabase-go` y no `supabase`: en la CLI 2.109.1 `migration up` tiene su propio motor, y `db push` delega en
  // `supabase-go`. Con este, el archivo se aplica en local como lo aplicaría un push.
  const aplicar = () => {
    const inicio = Date.now()
    const r = spawnSync('supabase-go migration up --local', { cwd: raiz, shell: true, encoding: 'utf8' })
    const salida = `${r.stdout}\n${r.stderr}`
    const ms = Date.now() - inicio
    decir(`  $ supabase-go migration up --local  → código ${r.status}, ${ms} ms, con el arranque de la CLI`)
    decir(salida.trim().replace(/^/gm, '  | '))
    return { code: r.status, salida, ms }
  }
  /** El mismo archivo con algo de más al final: para ver qué queda cuando falla lo último. */
  const conFallo = (archivo, sql, esperado, titulo) => {
    const bueno = readFileSync(archivo, 'utf8')
    writeFileSync(archivo, `${bueno}\n${sql}\n`)
    const r = aplicar()
    writeFileSync(archivo, bueno)
    comprobar(titulo, r.code !== 0 && esperado.test(r.salida), r.salida)
    return r
  }
  const sinConfirmar = (f) => f.filter((l) => !l.startsWith('FN|confirm_delivery_payment('))
  const encendida = (f) => /service_role:EXECUTE/.test(firma(f, 'confirm_delivery_payment')[0] ?? '')

  try {
    // Antes de tocar nada: se niega si hay una posterior a la 0311 sin revisar.
    armar('recuperar', copia)
    consulta(`insert into public.creation_idempotency (user_id, scope, key, request_hash, response)
      select user_id, 'create_manual_order', gen_random_uuid(), 'ensayo-0311', '{"id": "ensayo"}' from public.businesses
       where user_id is not null limit 1;`)
    const antes = foto()
    comprobar('la confirmación del pago único empieza encendida', encendida(antes))

    decir('\nApagar')
    escribir('apagar', N_APAGAR, copia)
    comprobar('entra', aplicar().code === 0 && version() === N_APAGAR)
    const apagada = foto()
    comprobar('service_role ya no puede confirmar el pago', !encendida(apagada))
    iguales('y nada más cambió', sinConfirmar(antes), sinConfirmar(apagada))

    decir('\nRevertir')
    const reversion = escribir('revertir', N_REVERTIR, copia)
    // `orders` tomada más tiempo del que espera el rollback (10 s), contando lo que tarda la CLI en arrancar.
    const retiene = spawn('docker', PSQL, { stdio: ['pipe', 'ignore', 'ignore'] })
    const soltado = new Promise((r) => retiene.on('close', r))
    retiene.stdin.end('begin; lock table public.orders in row share mode; select pg_sleep(45); rollback;\n')
    await new Promise((r) => setTimeout(r, 1500))
    let r = aplicar()
    comprobar('con `orders` ocupada, falla por su límite de espera', r.code !== 0 && /55P03|lock timeout/.test(r.salida), r.salida)
    iguales('y no cambió nada', apagada, foto())
    comprobar('ni registró la versión', version() === N_APAGAR)
    await soltado
    r = conFallo(reversion, 'select pg_sleep(60);', /transaction timeout/, 'si tarda más de 30 s en total, la base la corta')
    comprobar(`y no llegó a los 60 s (${r.ms} ms)`, r.ms < 50_000)
    iguales('tampoco cambió nada', apagada, foto())
    comprobar('ni registró la versión', version() === N_APAGAR)
    r = aplicar()
    comprobar('libre, la reversión entra', r.code === 0, r.salida)
    comprobar('y queda registrada', version() === N_REVERTIR)
    const revertida = foto()
    comprobar('la confirmación del pago único ya no existe', firma(revertida, 'confirm_delivery_payment').length === 0)
    for (const f of [
      'handle_prepaid_refund_on_cancel',
      'resolve_appeal',
      'register_appeal_refund',
      'resolve_fraud_claim',
      'create_manual_order_idempotently',
    ]) {
      comprobar(`existe ${f}`, firma(antes, f).length === 1)
      iguales(`se conserva ${f}`, firma(antes, f), firma(revertida, f))
    }
    iguales('se conservan las claves de pedidos manuales', antes.filter((l) => l.startsWith('CLAVE|')), revertida.filter((l) => l.startsWith('CLAVE|')))

    decir('\nEncender sin haber recuperado')
    let negativa = ''
    try {
      escribir('encender', N_RECUPERAR, copia)
    } catch (error) {
      negativa = error.message
    }
    comprobar('`armar encender` se niega', /ninguna posterior la recupera/.test(negativa), negativa)
    // Aunque alguien lo escribiera a mano, la base también se niega.
    const antesDeTiempo = join(copia, 'migrations', `${N_RECUPERAR}_${NOMBRE.encender}.sql`)
    writeFileSync(antesDeTiempo, componer('encender'))
    r = aplicar()
    comprobar('y la base también', r.code !== 0 && /No se enciende la confirmación/.test(r.salida), r.salida)
    comprobar('ni registró la versión', version() === N_REVERTIR)
    rmSync(antesDeTiempo)

    decir('\nRecuperar')
    const recuperacion = escribir('recuperar', N_RECUPERAR, copia)
    conFallo(recuperacion, `do $$ begin raise exception 'fallo inducido'; end $$;`, /fallo inducido/, 'con un fallo en la última línea, no entra')
    iguales('y todo sigue revertido', revertida, foto())
    comprobar('ni registró la versión', version() === N_REVERTIR)
    r = aplicar()
    comprobar('sin el fallo, la recuperación entra', r.code === 0, r.salida)
    comprobar('y queda registrada', version() === N_RECUPERAR)
    const recuperada = foto()
    comprobar('la confirmación del pago único existe y sigue APAGADA', firma(recuperada, 'confirm_delivery_payment').length === 1 && !encendida(recuperada))
    iguales('todo lo demás vuelve a estar igual que al empezar', sinConfirmar(antes), sinConfirmar(recuperada))

    decir('\nEncender')
    escribir('encender', N_ENCENDER, copia, [], N_RECUPERAR)
    comprobar('entra', aplicar().code === 0 && version() === N_ENCENDER)
    iguales('la base queda igual que al empezar: funciones, permisos, configuración, claves y saldos', antes, foto())
    decir(`historial: ${consulta("select string_agg(version || ' ' || name, ', ' order by version) from supabase_migrations.schema_migrations where version > '0310'")[0]}`)
    decir('\nEnsayo completo. Corre `pnpm db:cycle` para dejar la base local como estaba.')
  } finally {
    rmSync(raiz, { recursive: true, force: true })
  }
}

// Importado por sus pruebas no ejecuta nada.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const RENOVADOS = '--motorizados-renovados'
  const renovados = process.argv.includes(RENOVADOS)
  const argumentos = process.argv.slice(2).filter((a) => a !== RENOVADOS)
  const dice = argumentos.indexOf('--recuperada')
  const recuperada = dice < 0 ? undefined : argumentos.splice(dice, 2)[1]
  const [orden, modo, numero, ...resto] = argumentos
  const revisadas = resto.filter((r) => r !== '--revisada')
  const pares = resto.every((r, i) => (i % 2 === 0 ? r === '--revisada' : /^\d{4}$/.test(r)))
  if (orden === 'armar' && modo === 'encender' && !renovados) {
    console.error(
      'No se arma «encender»: un motorizado con la app anterior abierta cobraría otra vez el pago que el negocio confirme. ' +
        `Comprueba que cada uno en turno la cerró del todo y la volvió a abrir, y repite con ${RENOVADOS}.`,
    )
    process.exit(1)
  } else if (orden === 'armar' && pares && resto.length % 2 === 0) {
    try {
      console.log(escribir(modo, numero, SUPABASE, revisadas, recuperada))
    } catch (error) {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    }
  } else if (orden === 'ensayar' && (modo === undefined || (modo === '--log' && numero && resto.length === 0))) {
    if (numero) {
      registro = resolve(numero)
      writeFileSync(registro, '')
    }
    try {
      await ensayar()
      decir('RESULTADO: completo')
    } catch (error) {
      decir(`RESULTADO: FALLÓ\n${error instanceof Error ? error.message : error}`)
      process.exitCode = 1
    }
  } else {
    console.error(`uso: armar <${Object.keys(NOMBRE).join('|')}> <número> [--revisada <número>]… [--recuperada <número>] | ensayar [--log <archivo>]`)
    process.exit(64)
  }
}
