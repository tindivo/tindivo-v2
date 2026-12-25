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

test('se niega si una migración posterior nombra una función que va a reponer, y dice cuál y dónde', () => {
  for (const sql of [
    define('public.advance_order'),
    define('"public"."advance_order"'),
    `DO $x$ BEGIN EXECUTE $ddl$ ${define('public.advance_order')} $ddl$; END $x$;`,
    'DROP FUNCTION IF EXISTS public.advance_order(uuid);',
    'ALTER FUNCTION public.advance_order(uuid) SECURITY INVOKER;',
    'DROP FUNCTION public.otra(), public.advance_order(uuid);',
    `DO $x$ BEGIN EXECUTE format('alter function public.%I(uuid) stable', 'advance_order'); END $x$;`,
    'REVOKE EXECUTE ON FUNCTION public.advance_order(uuid) FROM service_role;',
    `select '--'; ${define('public.advance_order')}`,
    `select '/*'; ${define('public.advance_order')} select '*/5 * * * *';`,
    '-- una mención en un comentario también obliga a mirar: advance_order',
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

test('recuperar no pisa los ámbitos de clave que añadió una migración posterior; revertir no los toca', () => {
  const sql =
    'alter table public.creation_idempotency drop constraint creation_idempotency_scope_check;'
  conMigraciones({ '0312_ambito.sql': sql }, (raiz) => {
    assert.ok(armar('revertir', raiz))
    assert.throws(
      () => armar('recuperar', raiz),
      /creation_idempotency_scope_check \(0312_ambito\.sql\)/,
    )
  })
})

test('una migración ya revisada no la frena, y queda escrito; otra sin revisar, sí', () => {
  const mencion = '-- no toca advance_order'
  conMigraciones({ '0312_a.sql': mencion }, (raiz) => {
    const sql = armar('revertir', raiz, ['0312'])
    assert.match(sql, /^-- Revisadas a mano: 0312\n/)
    // El archivo armado así tampoco frena después a la recuperación.
    writeFileSync(join(raiz, 'migrations', '0313_se_revierte.sql'), sql)
    assert.ok(armar('recuperar', raiz, ['0312']))
  })
  conMigraciones({ '0312_a.sql': mencion, '0313_b.sql': mencion }, (raiz) => {
    assert.throws(() => armar('revertir', raiz, ['0312']), /advance_order \(0313_b\.sql\)/)
  })
})

test('no la frena otra función, aunque su nombre contenga el de una suya, ni un search_path', () => {
  const sql = `${define('public.otra_cosa')}\n${define('public.advance_order_v2')}\nset search_path = public, pg_temp;`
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
