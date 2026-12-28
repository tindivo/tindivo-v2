// Guardas del ensayo de restauración: que siga sin poder tocar nada fuera de sus dos contenedores. El ensayo en sí necesita
// Docker y una copia: Docs/operacion/copia-de-produccion.md §7.
//
//   node --test scripts/prod-restore/__tests__/prod-restore.test.mjs
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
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
  assert.deepEqual(ensayar.match(/\brm -f[^\n]*/g)?.filter((l) => !l.includes('OJO')), [
    'rm -f -v "$ARCHIVOS" "$BASE" >/dev/null 2>&1',
    'rm -f -v $ARCHIVOS $BASE"',
  ])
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
