// Guardas del ensayo de restauración: que siga sin poder tocar nada fuera de sus dos contenedores. El ensayo en sí necesita
// Docker y una copia: Docs/operacion/copia-de-produccion.md §7.
//
//   node --test scripts/prod-restore/__tests__/prod-restore.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8')
const sinComentarios = (t) => t.replace(/^\s*(#|\/\/).*$/gm, '')
const ensayar = sinComentarios(leer('../ensayar.sh'))
const ARCHIVOS = readdirSync(fileURLToPath(new URL('..', import.meta.url))).filter((f) => /\.(sh|mjs|cjs)$/.test(f))

test('los contenedores van sin red, en memoria y sin registro en disco', () => {
  const lanzados = ensayar.replaceAll('\\\n', ' ').split('\n').filter((l) => /\bdk run\b/.test(l))
  assert.equal(lanzados.length, 2)
  assert.match(lanzados[0], /--network none /)
  assert.match(lanzados[1], /--network "container:\$BASE" /)
  for (const l of lanzados) {
    assert.match(l, /--log-driver none/)
    assert.match(l, /--tmpfs/)
    assert.doesNotMatch(l, /\s(-p|-P|-v|--publish|--volume|--mount|--privileged)[\s=]/)
  }
})

test('ningún archivo nombra otra base: ni producción, ni la pila local', () => {
  for (const f of ARCHIVOS) {
    assert.doesNotMatch(leer(`../${f}`), /supabase\.co|pooler|zpnipajgwfthxhdtzhly|supabase_db_|host\.docker\.internal|5432[12]/, f)
  }
})

test('solo borra los dos contenedores que creó, por su nombre', () => {
  // Los de un ensayo anterior solo se nombran, con la orden para borrarlos: puede haber otro corriendo.
  assert.deepEqual(ensayar.match(/^.*\bdk rm\b.*$/gm), ['  dk rm -f -v "$ARCHIVOS" "$BASE" >/dev/null 2>&1'])
  assert.doesNotMatch(ensayar, /\bprune\b/)
})

test('concilia con las consultas de la copia, que siguen donde ensayar.sh las busca', () => {
  const guion = leer('../../prod-backup/en-contenedor.sh')
  assert.match(guion, /^SQL_ROLES="/m)
  assert.match(guion, /gr\.rolname;"$/m)
  assert.match(guion, /^sql_inventario\(\) \{[\s\S]*?INVENTARIO_OK[\s\S]*?^\}/m)
})

test('los atributos en memoria se comportan como fs-xattr', async () => {
  const x = createRequire(import.meta.url)('../xattr-en-memoria.cjs')
  await x.set('/a', 'user.tipo', 'image/png')
  assert.equal(String(await x.get('/a', 'user.tipo')), 'image/png')
  assert.deepEqual(await x.list('/a'), ['user.tipo'])
  await assert.rejects(x.get('/b', 'user.tipo'), { code: 'ENODATA' })
})

/** Una carpeta de usar y tirar. En Windows, bash entiende `C:/…`. */
function enCarpeta(prueba) {
  const dir = mkdtempSync(join(tmpdir(), 'tindivo-restauracion-')).replaceAll('\\', '/')
  try {
    prueba(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const guion = (f) => fileURLToPath(new URL(`../${f}`, import.meta.url)).replaceAll('\\', '/')

// ── La comparación, con archivos inventados ──────────────────────────────────
const CSV = {
  'politicas-rls': 'schemaname,tablename\npublic,orders',
  disparadores: 'esquema,tabla\npublic,orders',
  'permisos-relaciones': 'esquema,relname\npublic,orders',
  'permisos-columnas': 'esquema,relname',
  'permisos-funciones': 'esquema,proname\npublic,f',
  'storage-buckets': 'id\nreceipts',
  'storage-resumen': 'bucket_id,objetos',
  migraciones: 'version,name\n0317,x',
}
const objeto = (tipo, nombre, sql) => `--\n-- Name: ${nombre}; Type: ${tipo}; Schema: public; Owner: postgres\n--\n\n${sql}\n\n`
const ESTRUCTURA = [
  objeto('TABLE', 'orders', 'CREATE TABLE public.orders (\n    id uuid NOT NULL,\n    total numeric\n);'),
  objeto('SEQUENCE', 's', 'CREATE SEQUENCE public.s;'),
  objeto('CONSTRAINT', 'orders orders_pkey', 'ALTER TABLE ONLY public.orders ADD CONSTRAINT orders_pkey PRIMARY KEY (id);'),
  objeto('INDEX', 'orders_total', 'CREATE INDEX orders_total ON public.orders USING btree (total);'),
]
/** Lo que Postgres reescribe solo al restaurar, visto con la base local: los paréntesis de un CHECK y el orden de los roles. */
const REESCRITO = {
  copia: [
    objeto('TABLE', 'zonas', 'CREATE TABLE public.zonas (\n    CONSTRAINT c CHECK ((((a > 1) AND (a < 3)) AND (b > 0)))\n);'),
    objeto('POLICY', 'orders p', 'CREATE POLICY p ON public.orders FOR SELECT TO authenticated, anon USING (true);'),
  ],
  restaurada: [
    objeto('TABLE', 'zonas', 'CREATE TABLE public.zonas (\n    CONSTRAINT c CHECK (((a > 1) AND (a < 3) AND (b > 0)))\n);'),
    objeto('POLICY', 'orders p', 'CREATE POLICY p ON public.orders FOR SELECT TO anon, authenticated USING (true);'),
  ],
}

function comparar(dir, cambiar = () => {}) {
  for (const [raiz, lado, secuencias] of [
    [dir, 'copia', 'copia'],
    [`${dir}/restaurado`, 'restaurada', 'restauradas'],
  ]) {
    mkdirSync(`${raiz}/inventario`, { recursive: true })
    writeFileSync(`${raiz}/conteos.tsv`, 'public\torders\t3\t99\n')
    writeFileSync(`${raiz}/storage-objetos.jsonl`, '')
    for (const [f, filas] of Object.entries(CSV)) writeFileSync(`${raiz}/inventario/${f}.csv`, `${filas}\n`)
    mkdirSync(`${dir}/restaurado`, { recursive: true })
    // El orden de los objetos puede cambiar de una base a otra y no es una diferencia.
    const orden = lado === 'copia' ? ESTRUCTURA : ESTRUCTURA.toReversed()
    writeFileSync(`${dir}/restaurado/estructura-${lado}.sql`, `SET default_tablespace = '';\n\n${orden.join('')}${REESCRITO[lado].join('')}`)
    writeFileSync(`${dir}/restaurado/secuencias-${secuencias}.txt`, "SELECT pg_catalog.setval('public.s', 7, true);\n")
  }
  writeFileSync(`${dir}/esquemas-con-datos.txt`, 'public\n')
  cambiar(dir)
  const env = { ...process.env, TINDIVO_DIR_COPIA: dir }
  const r = spawnSync('bash', [guion('restaurar-dentro.sh'), 'comparar'], { env, encoding: 'utf8' })
  return { bien: r.status === 0, texto: r.stderr }
}

test('iguales: concilia, y dice cuánto comparó', () => {
  enCarpeta((dir) => {
    const r = comparar(dir)
    assert.ok(r.bien, r.texto)
    assert.match(r.texto, /2 tablas con sus columnas, 1 restricciones, 1 índices, 1 secuencias/)
    assert.match(r.texto, /solo difieren en paréntesis[^\n]*\n {3}TABLE public\.zonas\n/)
    assert.doesNotMatch(r.texto, /public\.orders/)
    assert.match(r.texto, /CONCILIADA/)
  })
})

test('lo que la copia no trae, o trae vacío, es un fallo y no un «igual»', () => {
  const faltas = [
    ...Object.keys(CSV).map((f) => `inventario/${f}.csv`),
    'conteos.tsv',
    'storage-objetos.jsonl',
    'restaurado/estructura-copia.sql',
    'restaurado/secuencias-copia.txt',
  ]
  for (const f of faltas) {
    enCarpeta((dir) => {
      const r = comparar(dir, () => rmSync(`${dir}/${f}`))
      assert.ok(!r.bien, f)
      assert.doesNotMatch(r.texto, /CONCILIADA/, f)
    })
  }
  enCarpeta((dir) => {
    const vaciar = () => {
      for (const lado of ['inventario', 'restaurado/inventario']) writeFileSync(`${dir}/${lado}/politicas-rls.csv`, 'schemaname,tablename\n')
    }
    assert.ok(!comparar(dir, vaciar).bien)
  })
})

test('nota un índice, una restricción, una columna o una secuencia distintos, y dice cuál', () => {
  const casos = [
    [(t) => t.replace(ESTRUCTURA[3], ''), /INDEX public\.orders_total/],
    // Fuera de las tablas, un paréntesis sí cuenta.
    [(t) => t.replace('btree (total)', 'btree ((total))'), /cambiaron:\n {3}INDEX public\.orders_total/],
    [(t) => t.replace(ESTRUCTURA[2], ''), /CONSTRAINT public\.orders orders_pkey/],
    [(t) => t.replace('total numeric', 'total integer'), /TABLE public\.orders/],
    [(t) => t.replace(ESTRUCTURA[1], ''), /SEQUENCE public\.s/],
  ]
  for (const [cambio, dice] of casos) {
    enCarpeta((dir) => {
      const f = `${dir}/restaurado/estructura-restaurada.sql`
      const r = comparar(dir, () => writeFileSync(f, cambio(readFileSync(f, 'utf8'))))
      assert.ok(!r.bien)
      assert.match(r.texto, dice)
    })
  }
  enCarpeta((dir) => {
    const r = comparar(dir, () => writeFileSync(`${dir}/restaurado/secuencias-restauradas.txt`, "SELECT pg_catalog.setval('public.s', 1, false);\n"))
    assert.ok(!r.bien)
    assert.match(r.texto, /por dónde va alguna secuencia/)
  })
})

// ── ¿Vale la copia para hoy? ─────────────────────────────────────────────────
const EXTERNA = '- sin configuración externa (Auth, Edge Functions): no entra en esta copia; va en otra entrega\n'
/** `hora` es UTC; el día, el de hoy en Lima. */
const sello = (hora, dias = 0) => {
  const d = new Date(Date.now() - 5 * 3600e3 + dias * 86400e3)
  return `${d.toISOString().slice(0, 10).replaceAll('-', '')}T${hora}Z`
}
function comprobar(cuando, cambiar = () => {}) {
  let r
  enCarpeta((casa) => {
    const copia = `${casa}/tindivo-copias/prod-${cuando}`
    mkdirSync(copia, { recursive: true })
    const partes = ['1-base.tar.gpg', '2-storage.tar.gpg']
    for (const f of partes) writeFileSync(`${copia}/${f}`, f)
    writeFileSync(`${copia}/SHA256SUMS`, partes.map((f) => `${createHash('sha256').update(f).digest('hex')} *${f}\n`).join(''))
    writeFileSync(`${copia}/RESUMEN.txt`, `destino:        prod (x)\ntomada (UTC):   ${cuando} · duración 25 s\n`)
    writeFileSync(`${copia}/PARCIAL.txt`, `COPIA PARCIAL. Motivos:\n${EXTERNA}`)
    cambiar(copia)
    r = spawnSync('bash', [guion('comprobar-copia.sh')], { env: { ...process.env, HOME: casa }, encoding: 'utf8' })
  })
  // Lo lee Jesús: ningún error de sistema, en inglés, delante del veredicto.
  assert.equal(r.stderr, '')
  return { codigo: r.status, texto: r.stdout }
}

test('solo vale una copia de hoy entre las 05:00 y las 12:00 de Lima', () => {
  for (const hora of ['100000', '131500', '170000']) assert.match(comprobar(sello(hora)).texto, /\nBIEN: /, hora)
  const casos = [
    [sello('131500', -1), /\nPARA: no es de hoy/],
    [sello('033000'), /\nPARA: no es de hoy/], // anoche, 22:30
    [sello('045900'), /\nPARA: no es de hoy/], // anoche, 23:59
    [sello('050000'), /\nPARA: es de antes de las 05:00/], // hoy, 00:00
    [sello('095959'), /\nPARA: es de antes de las 05:00/],
    [sello('170001'), /\nPARA: es de después de las 12:00/],
  ]
  for (const [cuando, dice] of casos) {
    const r = comprobar(cuando)
    assert.equal(r.codigo, 1, r.texto)
    assert.match(r.texto, dice)
    assert.doesNotMatch(r.texto, /BIEN/)
  }
})

test('una copia sin archivos, a medias, dañada o de otra base no vale, sea de la hora que sea', () => {
  const hoy = sello('131500')
  const casos = [
    [(c) => rmSync(`${c}/2-storage.tar.gpg`), /le falta 2-storage/],
    [(c) => writeFileSync(`${c}/PARCIAL.txt`, `x\n- parte 2 omitida: los archivos de Storage no están en la copia\n${EXTERNA}`), /algo más[\s\S]*parte 2 omitida/],
    [(c) => rmSync(`${c}/PARCIAL.txt`), /le falta PARCIAL/],
    [(c) => writeFileSync(`${c}/INCOMPLETA.txt`, 'x'), /no terminó/],
    [(c) => writeFileSync(`${c}/1-base.tar.gpg`, 'otra cosa'), /dañado/],
    [(c) => writeFileSync(`${c}/RESUMEN.txt`, `destino: local (x)\ntomada (UTC): ${hoy}\n`), /no es una copia de producción/],
    [(c) => writeFileSync(`${c}/RESUMEN.txt`, 'destino: prod (x)\n'), /no dice cuándo/],
    [(c) => rmSync(c, { recursive: true }), /no hay ninguna copia/],
  ]
  for (const [cambio, dice] of casos) {
    const r = comprobar(hoy, cambio)
    assert.equal(r.codigo, 1, r.texto)
    assert.match(r.texto, dice)
    assert.doesNotMatch(r.texto, /BIEN/)
  }
})
