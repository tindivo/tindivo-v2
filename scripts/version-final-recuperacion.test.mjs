// Pruebas de `armar`: `node --test scripts/version-final-recuperacion.test.mjs` (también en la CI). Sin base de datos.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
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

const MODOS = ['apagar', 'revertir', 'recuperar', 'encender']
/** Lo último que ejecuta un SQL, sin comentarios. */
const ultima = (sql) => sql.replace(/--[^\n]*/g, '').trim().split(';').filter((t) => t.trim()).at(-1).trim()
const CONFIRMAR = 'EXECUTE ON FUNCTION public.confirm_delivery_payment(uuid, uuid)'

test('sin migraciones posteriores a la 0311, arma los cuatro, todos con sus límites de espera', () => {
  conMigraciones({ '0311_a.sql': define('public.advance_order') }, (raiz) => {
    for (const modo of MODOS) {
      const sql = armar(modo, raiz)
      assert.match(sql, new RegExp(`armar ${modo}\\)`))
      assert.match(sql, /set_config\('lock_timeout', '10s', true\)/)
      assert.match(sql, /set_config\('transaction_timeout', '30s', true\)/)
    }
  })
})

test('recuperar termina con la confirmación apagada: encenderla es otro archivo, posterior (CAX-A2-007)', () => {
  conMigraciones({}, (raiz) => {
    const recuperar = armar('recuperar', raiz)
    assert.equal(ultima(recuperar), `REVOKE ${CONFIRMAR} FROM service_role`)
    assert.equal(ultima(armar('apagar', raiz)), `REVOKE ${CONFIRMAR} FROM service_role`)
    assert.equal(ultima(armar('encender', raiz)), `GRANT ${CONFIRMAR} TO service_role`)
    assert.match(armar('encender', raiz), /No se enciende la confirmación/)
  })
})

test('con un «encender» viejo sin apagado posterior no se arma otro; tras apagar de nuevo, sí', () => {
  const encender = armar('encender')
  const apagar = armar('apagar')
  conMigraciones({ '0318_a.sql': apagar, '0319_e.sql': encender }, (raiz) => {
    assert.throws(() => armar('encender', raiz), /ya está la 0319 \(encender\)[\s\S]*git rm/)
  })
  conMigraciones({ '0318_a.sql': apagar, '0319_e.sql': encender, '0320_a.sql': apagar }, (raiz) => {
    assert.ok(armar('encender', raiz))
  })
})

test('sin decir que los motorizados ya renovaron su app, la orden de encender no escribe nada (CAX-A2-007)', () => {
  const script = fileURLToPath(new URL('./version-final-recuperacion.mjs', import.meta.url))
  const r = spawnSync(process.execPath, [script, 'armar', 'encender', '9999'], { encoding: 'utf8' })
  assert.equal(r.status, 1, r.stdout)
  assert.match(r.stderr, /motorizado con la app anterior/)
  assert.equal(r.stdout, '')
})

const SALIDA_DEL_FRENO = /<!-- salida-del-freno[\s\S]*?<!-- fin: salida-del-freno -->/

test('las dos guías dicen lo mismo de cómo se sale del freno (CAX-A2-010)', () => {
  const bloques = ['ventana-prod.md', 'revertir-la-version-final.md'].map(
    (guia) => readFileSync(new URL(`../Docs/operacion/${guia}`, import.meta.url), 'utf8').match(SALIDA_DEL_FRENO)?.[0],
  )
  assert.ok(bloques[0])
  assert.equal(bloques[1], bloques[0])
})

test('las órdenes `armar` de las guías, tal cual y en su orden, las acepta el script', () => {
  const repo = fileURLToPath(new URL('..', import.meta.url))
  // En revertir-la-version-final.md, volver a encender sin haber revertido es otro camino: va detrás de `apagar`, no en la cadena.
  const texto = (guia) => {
    const t = readFileSync(join(repo, 'Docs/operacion', guia), 'utf8')
    return guia === 'ventana-prod.md' ? t : t.replace(SALIDA_DEL_FRENO, '')
  }
  const ordenes = (guia) =>
    [...texto(guia).matchAll(/^ *node (scripts\/\S+) (armar .*?)\r?$/gm)].map(
      (m) => [m[1], ...m[2].trim().split(/\s+/)],
    )
  const guias = { 'revertir-la-version-final.md': MODOS, 'ventana-prod.md': ['apagar', 'encender'] }
  for (const [guia, modos] of Object.entries(guias)) {
    assert.deepEqual(ordenes(guia).map((o) => o[2]), modos, guia)
    // Una copia: `armar` escribe en `supabase/migrations`.
    const copia = mkdtempSync(join(tmpdir(), 'tindivo-guia-'))
    try {
      mkdirSync(join(copia, 'scripts'))
      for (const f of ['version-final-recuperacion.mjs', 'db-lock-guard.mjs']) {
        cpSync(join(repo, 'scripts', f), join(copia, 'scripts', f))
      }
      const migraciones = join(copia, 'supabase/migrations')
      cpSync(join(repo, 'supabase/migrations'), migraciones, { recursive: true })
      cpSync(join(repo, 'supabase/rollbacks'), join(copia, 'supabase/rollbacks'), { recursive: true })
      // Si ya se armó alguna de verdad, no cuenta: la guía se sigue desde el principio.
      for (const a of readdirSync(migraciones)) {
        if (readFileSync(join(migraciones, a), 'utf8').startsWith('-- Generado por')) rmSync(join(migraciones, a))
      }
      let anterior = Number(readdirSync(migraciones).sort().at(-1).slice(0, 4))
      for (const orden of ordenes(guia)) {
        const r = spawnSync(process.execPath, orden, { cwd: copia, encoding: 'utf8' })
        assert.equal(r.status, 0, `${guia}: ${orden.join(' ')}\n${r.stderr}`)
        assert.equal(Number(orden[3]), anterior + 1, `${guia}: ${orden.join(' ')} no es el número siguiente`)
        anterior += 1
      }
    } finally {
      rmSync(copia, { recursive: true, force: true })
    }
  }
})

test('revertir no quita la función de los pedidos manuales: la API nueva se queda puesta (CAX-A2-005)', () => {
  conMigraciones({}, (raiz) => {
    const sql = armar('revertir', raiz)
    assert.doesNotMatch(sql, /drop function if exists public\.create_manual_order_idempotently/)
    assert.match(sql, />>> 0310_[\s\S]*>>> 0302_/)
    assert.match(armar('recuperar', raiz), />>> 0302_[\s\S]*>>> 0311_/)
  })
})

test('se niega ante cualquier migración posterior sin revisar, y dice cuál y qué nombra', () => {
  const casos = [
    [define('public.advance_order'), /0312_otra\.sql \(nombra .*advance_order/],
    [`DO $x$ BEGIN EXECUTE format('alter function public.%I(uuid) stable', 'advance_order'); END $x$;`, /nombra .*advance_order/],
    ['-- una mención en un comentario también obliga a mirar: advance_order', /nombra .*advance_order/],
    // CAX-B-008: una configuración o un permiso, sin tocar ninguna función.
    [
      `update public.app_settings set value = jsonb_set(value, '{validationMinutes}', '12') where key = 'timers';`,
      /nombra app_settings, timers, validationMinutes/,
    ],
    [`update public.app_settings set value = '48' where key = 'payment_block_window_hours';`, /payment_block_window_hours/],
    ['grant insert, update on table public.drivers to authenticated;', /nombra grant/],
    ['revoke update on public.menu_items from authenticated;', /nombra revoke/],
    ['alter default privileges in schema public grant insert on tables to authenticated;', /nombra grant, privileges/],
    [
      'create table public.nueva (id int); grant insert on table public.nueva to authenticated;',
      /nombra grant/,
    ],
    // Lo que ningún texto delata también se mira.
    [`do $x$ begin execute convert_from(decode('…', 'base64'), 'utf8'); end $x$;`, /no nombra nada de lo que se repone/],
    [define('public.otra_cosa'), /no nombra nada de lo que se repone/],
  ]
  for (const [sql, esperado] of casos) {
    conMigraciones({ '0312_otra.sql': sql }, (raiz) => {
      for (const modo of ['revertir', 'recuperar', 'encender']) {
        assert.throws(() => armar(modo, raiz), /0312_otra\.sql/, `${modo}: ${sql}`)
      }
      assert.throws(() => armar('recuperar', raiz), esperado, sql)
      // Apagar solo quita un permiso y no puede esperar a nadie.
      assert.ok(armar('apagar', raiz))
    })
  }
})

for (const { numero, nombre, suyo, retoque } of [
  {
    numero: '0312',
    nombre: '0312_a_push_registration_ends_with_its_session.sql',
    suyo: /register_push_device|column (if not exists )?session_id/i,
    retoque: 'grant update on public.push_subscriptions to authenticated;',
  },
  {
    numero: '0313',
    nombre: '0313_a_stale_release_does_not_fit_another_trip.sql',
    suyo: /apply_order_transfer|driver_courier_step/,
    retoque: 'grant execute on function public.apply_order_transfer to authenticated;',
  },
  {
    numero: '0314',
    nombre: '0314_retention_waits_for_open_money.sql',
    suyo: /retention_\w+_due|retention_refund_open|anonymize_old_cash_settlement_notes/,
    retoque: 'grant execute on function public.retention_refund_open to authenticated;',
  },
  {
    numero: '0315',
    nombre: '0315_a_signed_out_account_keeps_no_push.sql',
    suyo: /drop_push_of_signed_out_accounts/,
    retoque: 'grant execute on function public.drop_push_of_signed_out_accounts to authenticated;',
  },
  {
    numero: '0317',
    nombre: '0317_a_deleted_accounts_proof_waits_for_open_money.sql',
    suyo: /proof_purge|retention_\w+_open/,
    retoque: 'grant execute on function public.proof_purge_kept to authenticated;',
  },
]) {
  test(`la ${numero} ya está revisada: se arma con ella puesta y no la toca; si alguien la cambia, vuelve a pedirse`, () => {
    const sql = readFileSync(new URL(`../supabase/migrations/${nombre}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    assert.match(sql, suyo)
    // En Windows el archivo puede llegar con saltos CRLF: es el mismo.
    for (const texto of [sql, sql.replace(/\n/g, '\r\n')]) {
      conMigraciones({ [nombre]: texto }, (raiz) => {
        for (const modo of MODOS) assert.doesNotMatch(armar(modo, raiz), suyo)
      })
    }
    conMigraciones({ [nombre]: `${sql}\n${retoque}\n` }, (raiz) => {
      assert.throws(() => armar('recuperar', raiz), new RegExp(`sin revisar: ${numero}_`))
      assert.ok(armar('recuperar', raiz, [numero]))
    })
  })
}

test('una migración con un número bajo que estaba libre también se pide: puede no estar aplicada', () => {
  for (const nombre of ['0296_de_otra_rama.sql', '0300_de_otra_rama.sql', '0294_de_otra_rama.sql']) {
    conMigraciones({ [nombre]: define('public.advance_order') }, (raiz) => {
      for (const modo of ['revertir', 'recuperar', 'encender']) {
        assert.throws(() => armar(modo, raiz), new RegExp(`sin revisar: ${nombre} \\(`), modo)
        assert.ok(armar(modo, raiz, [nombre.slice(0, 4)]))
      }
      assert.ok(armar('apagar', raiz))
    })
  }
  // Las que el repo ya tenía no se piden.
  conMigraciones({ '0295_a.sql': define('public.advance_order'), '0301_b.sql': '-- advance_order' }, (raiz) => {
    for (const modo of MODOS) assert.ok(armar(modo, raiz))
  })
})

test('encender se niega con la base sin recuperar o sin decir que la recuperación ya está aplicada', () => {
  conMigraciones({}, (raiz) => {
    const poner = (nombre, sql) => writeFileSync(join(raiz, 'migrations', nombre), sql)
    // Solo se apagó: no hay nada que recuperar.
    poner('0312_apagar.sql', armar('apagar', raiz))
    assert.ok(armar('encender', raiz))
    poner('0313_revertir.sql', armar('revertir', raiz))
    assert.throws(() => armar('encender', raiz), /la 0313 revierte la versión final y ninguna posterior la recupera/)
    assert.throws(() => armar('encender', raiz, [], '0313'), /ninguna posterior la recupera/)
    poner('0314_recuperar.sql', armar('recuperar', raiz))
    assert.throws(() => armar('encender', raiz), /la 0314 \(recuperar\) ya está aplicada[\s\S]*migration list/)
    assert.throws(() => armar('encender', raiz, [], '0313'), /--recuperada 0314/)
    assert.ok(armar('encender', raiz, [], '0314'))
    // Una segunda reversión vuelve a exigir su recuperación.
    poner('0316_revertir.sql', armar('revertir', raiz))
    assert.throws(() => armar('encender', raiz, [], '0314'), /la 0316 revierte/)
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
    assert.throws(() => armar('revertir', raiz, ['0312']), (e) => {
      assert.match(e.message, /0313_b\.sql \(nombra .*advance_order/)
      assert.doesNotMatch(e.message, /0312_a\.sql/)
      return true
    })
  })
})

test('lo que armó este script no frena el paso siguiente; retocado a mano, sí', () => {
  const pasos = {}
  MODOS.forEach((modo, i) => {
    conMigraciones(pasos, (raiz) => {
      pasos[`${312 + i}_${modo}.sql`.padStart(`0312_${modo}.sql`.length, '0')] = armar(modo, raiz, [], '0314').replace(/\r?\n/g, '\r\n')
    })
  })
  assert.deepEqual(Object.keys(pasos), ['0312_apagar.sql', '0313_revertir.sql', '0314_recuperar.sql', '0315_encender.sql'])
  const [apagar, revertir] = Object.values(pasos)
  conMigraciones({ '0312_apagar.sql': apagar, '0313_revertir.sql': `${revertir}\n-- retoque\n` }, (raiz) => {
    assert.throws(() => armar('recuperar', raiz), /0313_revertir\.sql/)
  })
})
