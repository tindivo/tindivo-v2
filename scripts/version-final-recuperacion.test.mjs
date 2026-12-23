// Pruebas de `armar`: `node --test scripts/version-final-recuperacion.test.mjs` (también en la CI). Sin base de datos.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { armar } from './version-final-recuperacion.mjs'

/** Una carpeta `supabase` con solo estas migraciones; las 0302–0311 y sus rollbacks se leen siempre del repo. */
function conMigraciones(archivos, probar) {
  const raiz = mkdtempSync(join(tmpdir(), 'tindivo-armar-'))
  try {
    mkdirSync(join(raiz, 'migrations'))
    for (const [nombre, sql] of Object.entries(archivos)) {
      writeFileSync(join(raiz, 'migrations', nombre), sql)
    }
    return probar(raiz)
  } finally {
    rmSync(raiz, { recursive: true, force: true })
  }
}
const define = (f) =>
  `create or replace function ${f}(p uuid) returns void language sql as $$ select 1 $$;`

test('sin migraciones posteriores a la 0311, arma las dos', () => {
  conMigraciones({ '0311_a.sql': define('public.advance_order') }, (raiz) => {
    assert.match(armar('revertir', raiz), /armar revertir/)
    assert.match(armar('recuperar', raiz), /armar recuperar/)
  })
})

test('se niega si una migración posterior define una función que va a reponer, y dice cuál y dónde', () => {
  for (const sql of [
    define('public.advance_order'),
    define('"public"."advance_order"'),
    `DO $x$ BEGIN EXECUTE $ddl$ ${define('public.advance_order')} $ddl$; END $x$;`,
    'DROP FUNCTION IF EXISTS public.advance_order(uuid);',
    'ALTER FUNCTION public.advance_order(uuid) SECURITY INVOKER;',
  ]) {
    conMigraciones({ '0312_otra.sql': sql }, (raiz) => {
      for (const modo of ['revertir', 'recuperar']) {
        assert.throws(() => armar(modo, raiz), /advance_order \(0312_otra\.sql\)/, `${modo}: ${sql}`)
      }
    })
  }
})

test('corregir una función que la reversión conserva deja revertir, y no deja recuperar encima', () => {
  conMigraciones({ '0312_arreglo.sql': define('public.resolve_appeal') }, (raiz) => {
    assert.ok(armar('revertir', raiz))
    assert.throws(() => armar('recuperar', raiz), /resolve_appeal \(0312_arreglo\.sql\)/)
  })
})

test('no la frenan otra función ni una mención en un comentario', () => {
  const sql = `-- create or replace function public.advance_order(uuid)\n${define('public.otra_cosa')}`
  conMigraciones({ '0312_otra.sql': sql }, (raiz) => {
    assert.ok(armar('revertir', raiz))
    assert.ok(armar('recuperar', raiz))
  })
})

test('lo que armó este script no frena el paso siguiente; retocado a mano, sí', () => {
  const revertir = conMigraciones({}, (raiz) => armar('revertir', raiz))
  conMigraciones({ '0312_se_revierte.sql': revertir.replace(/\r?\n/g, '\r\n') }, (raiz) => {
    assert.ok(armar('recuperar', raiz))
  })
  conMigraciones({ '0312_se_revierte.sql': `${revertir}\n-- retoque\n` }, (raiz) => {
    assert.throws(() => armar('recuperar', raiz), /0312_se_revierte\.sql/)
  })
})
