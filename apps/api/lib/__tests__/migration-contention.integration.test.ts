/**
 * Aplicar y revertir las migraciones 0304–0311 con otras sesiones escribiendo a la vez (Codex, versión final, lotes A y
 * A2: CAX-A-004, CAX-A-005, CAX-A2-002 y CAX-A2-003).
 *
 * CÓMO: una sesión `psql` retiene de verdad lo que le toca y la migración (o su rollback) corre en otra. Salvo en K5, la
 * segunda termina en ROLLBACK: la base compartida no cambia.
 *
 * QUÉ AMARRA
 *   K1 · 0311 con una creación retenida más de lo que espera: falla sola (55P03) y las creaciones que hacían cola
 *        detrás siguen.
 *   K2 · 0311 con una creación corta delante: la espera, se aplica y deja `lock_timeout` como estaba.
 *   K3 · 0308 con un cargo retenido más de lo que espera: falla sola (55P03).
 *   K4 · 0308 con un saldo por corregir y su negocio en plena liquidación: cede y la liquidación termina; al
 *        reintentar, el saldo queda bien. Nunca un interbloqueo (40P01).
 *   K5 · el rollback de la 0311 no espera a una creación manual en curso, no borra ninguna clave y, al volver a aplicar
 *        la 0311, el reintento devuelve el mismo pedido.
 *   K6 · los rollbacks de la 0304 y la 0305 conservan el valor que el operador cambió después, también si lo está
 *        cambiando mientras corren, y no pisan los demás relojes.
 *        Si esa fila está tomada más de lo que esperan, fallan solos (55P03) y devuelven `lock_timeout` a como estaba.
 *   K7 · el rollback de la 0307 conserva el permiso que alguien cambió después y repone los demás.
 *   K8 · 0308 con la TABLA de negocios bloqueada: falla en el acto, sin límite de espera previo (`lock_timeout = 0`),
 *        suelta los cargos, no cambia ningún saldo y al reintentar lo corrige.
 *   K9 · 0304 y 0305 sin su clave de configuración y con otra sesión creándola a la vez: si va delante, su valor queda
 *        en la preimagen y vuelve al revertir; si llega entre la captura y el cambio, espera y no se pierde.
 *   K10 · el rollback de la 0307 con un permiso (de una tabla, o por defecto) que otra sesión cambia a la vez: entre la
 *        lectura y el primer DCL no entra nadie; si lo estaban cambiando ya, aborta entero o falla por su límite.
 *   K11 · la 0307 no captura una preimagen que otro cambie antes de su REVOKE.
 *   K12 · la 0307 solo guarda lo que tomó: si mientras corre otra sesión crea, borra o renombra una tabla o una vista,
 *        aunque no haya confirmado, aborta entera; al repetirla entra todo. Lo creado tras el último control no se puede
 *        frenar: lo encuentra la consulta de `deploy.md`.
 *   K13 · la 0307 se niega si hay permisos de escritura por columna, que no guarda, o si al terminar `anon` o
 *        `authenticated` siguen escribiendo en algo que no es una de las diez excepciones.
 *   K14 · un permiso por columna que otra sesión da mientras corre la 0307 o su rollback no se pierde en silencio: o ya
 *        estaba y aborta entera, o espera y falla él. Tomar las columnas no cambia ningún permiso ni frena a quien lee o
 *        escribe datos.
 *   K15 · la 0307 se niega si los privilegios por defecto de `postgres`, globales o en `public`, seguirían dando escritura
 *        a los clientes en las tablas nuevas.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as espera } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { E2E as FIXTURES } from '../../scripts/e2e-fixtures'
import { cleanupLedgerWorld, type LedgerWorld, seedLedgerWorld } from './helpers/ledger-fixtures'
import { localClient as db } from './helpers/local-db'
import { psql, sesionRetenida } from './helpers/psql-session'

const SUPABASE_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../../supabase')

function archivo(carpeta: 'migrations' | 'rollbacks', numero: string) {
  const dir = join(SUPABASE_DIR, carpeta)
  const nombre = readdirSync(dir).find((f) => f.startsWith(`${numero}_`))
  if (!nombre) throw new Error(`no existe ${carpeta}/${numero}`)
  return `${readFileSync(join(dir, nombre), 'utf8')}\n;\n`
}
/** El archivo con una pausa de 3 s justo antes de `marca`: ahí entra la otra sesión. */
function conPausa(sql: string, marca: string, pausa: string) {
  expect(sql.split(marca), `la marca no sale una sola vez: ${marca}`).toHaveLength(2)
  return sql.replace(marca, () => `${pausa}\n${marca}`)
}
/** Espera a que la sesión `app` esté dormida en su pausa. */
async function dormida(app: string) {
  for (let i = 0; i < 100; i++) {
    const r = await psql(`SELECT count(*) FROM pg_stat_activity
      WHERE application_name = '${app}' AND wait_event = 'PgSleep';`)
    if (r.lineas[0] === '1') return
    await espera(50)
  }
  throw new Error(`la sesión ${app} nunca llegó a su pausa`)
}
const migracion = (n: string) => archivo('migrations', n)
const rollback = (n: string) => archivo('rollbacks', n)
/** Una corrida que no deja rastro. */
const ensayo = (...sql: string[]) => psql(['BEGIN;', ...sql, 'ROLLBACK;'].join('\n'))

/** Prefijo que barre `PREFIJO_TELEFONO_EDICION` del globalSetup. */
const TEL = '987654790'
const mundos: LedgerWorld[] = []
const claves: string[] = []

afterEach(async () => {
  const { data } = await db.from('orders').select('id').eq('customer_phone', TEL)
  for (const { id } of data ?? []) {
    await db.from('domain_events').delete().eq('aggregate_id', id)
    await db.from('order_event_log').delete().eq('order_id', id)
    await db.from('orders').delete().eq('id', id)
  }
  await db.from('address_directory').delete().eq('phone', TEL)
  if (claves.length) await db.from('creation_idempotency').delete().in('key', claves.splice(0))
  while (mundos.length) {
    const w = mundos.pop()
    if (!w) continue
    await db.from('business_charges').delete().eq('business_id', w.businessId)
    await db.from('restaurant_payments').delete().eq('business_id', w.businessId)
    await cleanupLedgerWorld(w)
  }
})

function clave() {
  const k = crypto.randomUUID()
  claves.push(k)
  return k
}

const ARGS = {
  p_delivery_method: 'delivery',
  p_payment_intent: 'pending_cash',
  p_total_amount: 30,
  p_customer_name: 'Vecino Contencion',
  p_customer_phone: TEL,
  p_prep_time_minutes: 20,
  p_delivery_reference: 'Porton verde frente al parque',
  p_delivery_distance_band: 'near',
}
const crearManual = (key: string) =>
  db.rpc('create_manual_order_idempotently', {
    p_business_user_id: FIXTURES.BUSINESS_USER_ID,
    p_key: key,
    p_request_hash: 'k',
    p_args: ARGS,
  })
const crearManualSql = (key: string) =>
  `SELECT public.create_manual_order_idempotently('${FIXTURES.BUSINESS_USER_ID}', '${key}', 'k', '${JSON.stringify(ARGS)}') IS NOT NULL;`
/** Una clave de otro canal sin confirmar: lo que tiene tomado cualquier creación de pedido en curso. */
const claveDeCliente = (key: string) =>
  `INSERT INTO public.creation_idempotency (user_id, scope, key, request_hash)
   VALUES ('${FIXTURES.CUSTOMER_USER_ID}', 'create_order', '${key}', 'k');`

describe('aplicar la 0311 y la 0308 con otras sesiones escribiendo (CAX-A-004)', () => {
  it('K1. la 0311 no espera más de lo previsto a una creación larga, y la cola de detrás sigue', async () => {
    const { terminado } = await sesionRetenida(
      'k1',
      `${claveDeCliente(clave())} SELECT pg_sleep(9);`,
    )
    const aplicar = ensayo(migracion('0311'))
    // Otra creación, detrás de la migración en la cola del bloqueo.
    await espera(1000)
    const enCola = await crearManual(clave())
    const r = await aplicar
    await terminado

    expect(r.code, 'debió fallar por sí sola').not.toBe(0)
    expect(r.stderr).toMatch(/lock timeout/i)
    expect(r.ms).toBeLessThan(8000)
    expect(enCola.error, JSON.stringify(enCola.error)).toBeNull()
  }, 40_000)

  it('K2. la 0311 espera a una creación corta, se aplica y devuelve lock_timeout a como estaba', async () => {
    const { terminado } = await sesionRetenida('k2', claveDeCliente(clave()))
    const r = await ensayo(
      `SET LOCAL lock_timeout = '7s';`,
      migracion('0311'),
      `SELECT 'LT|' || current_setting('lock_timeout');`,
    )
    await terminado
    expect(r.code, r.stderr).toBe(0)
    expect(r.lineas).toContain('LT|7s')
  }, 40_000)

  it('K3. la 0308 no espera más de lo previsto a un cargo sin confirmar', async () => {
    const w = await seedLedgerWorld()
    mundos.push(w)
    const { terminado } = await sesionRetenida(
      'k3',
      `INSERT INTO public.business_charges (business_id, charge_type, amount, description)
       VALUES ('${w.businessId}', 'commission', 3.00, 'K3'); SELECT pg_sleep(13);`,
    )
    const r = await ensayo(migracion('0308'))
    await terminado
    expect(r.code, 'debió fallar por sí sola').not.toBe(0)
    expect(r.stderr).toMatch(/lock timeout/i)
    expect(r.ms).toBeLessThan(13_000)
  }, 40_000)

  it('K4. la 0308 cede ante una liquidación en curso, la liquidación termina y el reintento corrige el saldo', async () => {
    const w = await seedLedgerWorld()
    mundos.push(w)
    const { data: cargo, error } = await db
      .from('business_charges')
      .insert({
        business_id: w.businessId,
        charge_type: 'commission',
        amount: 3,
        description: 'K4',
      })
      .select('id')
      .single()
    if (error) throw new Error(error.message)
    // Un saldo que se quedó atrás: el que la 0308 tiene que corregir.
    await db.from('businesses').update({ balance_due: 1 }).eq('id', w.businessId)

    // Bloquea el negocio (lo primero que hace `settle_business_charges`), duerme y recién entonces liquida.
    const { terminado } = await sesionRetenida(
      'k4',
      `SELECT 1 FROM public.businesses WHERE id = '${w.businessId}' FOR UPDATE;
       SELECT pg_sleep(2);
       SELECT public.settle_business_charges('${w.businessId}', ARRAY['${cargo.id}']::uuid[], 3.00, 'yape', 'K4', '${w.businessUserId}');`,
    )
    // Un solo desenlace por sesión: si una espera a la otra con algo tomado, Postgres corta a una (40P01).
    const [liquidacion, r] = await Promise.all([
      terminado.then(
        () => 'ok',
        (e: Error) => e.message,
      ),
      ensayo(migracion('0308')),
    ])
    expect(liquidacion).toBe('ok')
    expect(r.stderr).not.toMatch(/deadlock/i)
    expect(r.code, 'debió ceder').not.toBe(0)
    expect(r.stderr).toMatch(/could not obtain lock/i)

    const { data: c } = await db
      .from('business_charges')
      .select('status')
      .eq('id', cargo.id)
      .single()
    expect(c?.status).toBe('settled')

    await db.from('businesses').update({ balance_due: 7 }).eq('id', w.businessId)
    const otra = await ensayo(
      migracion('0308'),
      `SELECT 'SALDO|' || balance_due FROM public.businesses WHERE id = '${w.businessId}';`,
    )
    expect(otra.code, otra.stderr).toBe(0)
    expect(otra.lineas).toContain('SALDO|0.00')
  }, 40_000)
})

describe('revertir la 0311 con creaciones en curso (CAX-A2-002)', () => {
  it('K5. no espera, no borra claves y al volver a aplicarla el reintento devuelve el mismo pedido', async () => {
    const confirmada = clave()
    const antes = await crearManual(confirmada)
    expect(antes.error, JSON.stringify(antes.error)).toBeNull()
    const idAntes = (antes.data as { data: { id: string } }).data.id
    const enCurso = clave()

    try {
      const { terminado } = await sesionRetenida(
        'k5',
        `${crearManualSql(enCurso)} SELECT pg_sleep(1);`,
      )
      // El rollback corre DE VERDAD y confirma, con esa creación todavía sin confirmar.
      const r = await psql(['BEGIN;', rollback('0311'), 'COMMIT;'].join('\n'))
      expect(r.code, r.stderr).toBe(0)
      expect(r.ms, 'esperó a la creación en curso').toBeLessThan(2000)
      await terminado

      const { data: filas } = await db
        .from('creation_idempotency')
        .select('key,resource_id')
        .in('key', [confirmada, enCurso])
      expect(filas).toHaveLength(2)
      expect(filas?.every((f) => f.resource_id)).toBe(true)
      // Sin la función no se crea nada: falla cerrada.
      expect((await crearManual(clave())).error).not.toBeNull()
    } finally {
      const vuelta = await psql(
        ['BEGIN;', migracion('0311'), 'COMMIT;', "NOTIFY pgrst, 'reload schema';"].join('\n'),
      )
      expect(vuelta.code, vuelta.stderr).toBe(0)
      // PostgREST recarga su lista de funciones por su cuenta.
      await espera(1500)
    }

    const repetido = await crearManual(confirmada)
    expect(repetido.error, JSON.stringify(repetido.error)).toBeNull()
    expect(repetido.data).toMatchObject({ replayed: true, data: { id: idAntes } })
    expect((await crearManual(enCurso)).data).toMatchObject({ replayed: true })
    const { data: todos } = await db.from('orders').select('id').eq('customer_phone', TEL)
    expect(todos).toHaveLength(2)
  }, 40_000)
})

describe('revertir sin pisar lo que el operador cambió después (CAX-A2-003)', () => {
  const VENTANA = `SELECT 'V|' || coalesce((SELECT value::text FROM public.app_settings
    WHERE key = 'payment_block_window_hours'), 'AUSENTE');`
  const TIMERS = `SELECT 'T|' || (value ->> 'validationMinutes') || '|' || (value ->> 'acceptanceMinutes')
    FROM public.app_settings WHERE key = 'timers';`

  it('K6a. la 0304 instaló 24 y el operador puso 48: el rollback deja 48', async () => {
    const r = await ensayo(
      `UPDATE public.app_settings SET value = '48' WHERE key = 'payment_block_window_hours';`,
      rollback('0304'),
      VENTANA,
    )
    expect(r.code, r.stderr).toBe(0)
    expect(r.lineas).toContain('V|48')
  })

  it('K6b. sin cambios del operador, el rollback de la 0304 quita la clave que ella puso', async () => {
    const r = await ensayo(rollback('0304'), VENTANA)
    expect(r.code, r.stderr).toBe(0)
    expect(r.lineas).toContain('V|AUSENTE')
  })

  it.each([
    [
      'K6c. la 0304, con el operador cambiándola a 48 en ese momento, deja 48',
      '0304',
      `UPDATE public.app_settings SET value = '48' WHERE key = 'payment_block_window_hours';`,
      VENTANA,
      'V|48',
    ],
    [
      'K6d. la 0305, con el operador pasando de 8 a 12 en ese momento, deja 12',
      '0305',
      `UPDATE public.app_settings SET value = value || '{"validationMinutes": 12}' WHERE key = 'timers';`,
      TIMERS,
      'T|12|8',
    ],
    [
      'K6e. la 0305, con el operador cambiando OTRO reloj, revierte el suyo y conserva ese',
      '0305',
      `UPDATE public.app_settings SET value = value || '{"acceptanceMinutes": 9}' WHERE key = 'timers';`,
      TIMERS,
      'T|5|9',
    ],
  ])('%s', async (_titulo, numero, cambio, leer, esperado) => {
    const { data: antes } = await db
      .from('app_settings')
      .select('*')
      .in('key', ['timers', 'payment_block_window_hours'])
    try {
      const { terminado } = await sesionRetenida(`k6-${numero}`, cambio)
      const r = await ensayo(rollback(numero), leer)
      await terminado
      expect(r.code, r.stderr).toBe(0)
      expect(r.lineas).toContain(esperado)
    } finally {
      const { error } = await db.from('app_settings').upsert(antes ?? [])
      expect(error).toBeNull()
    }
  })

  it.each([
    '0304',
    '0305',
  ])('K6f. el rollback de la %s no espera más de lo previsto a quien tiene tomada la configuración', async (numero) => {
    const { terminado } = await sesionRetenida(
      `k6f-${numero}`,
      `SELECT 1 FROM public.app_settings WHERE key IN ('timers', 'payment_block_window_hours') FOR UPDATE;
         SELECT pg_sleep(20);`,
      'ROLLBACK',
    )
    const r = await ensayo(rollback(numero))
    await terminado
    expect(r.code, 'debió fallar por sí solo').not.toBe(0)
    expect(r.stderr).toMatch(/lock timeout/i)
    expect(r.ms).toBeLessThan(18_000)

    const libre = await ensayo(
      `SET LOCAL lock_timeout = '7s';`,
      rollback(numero),
      `SELECT 'LT|' || current_setting('lock_timeout');`,
    )
    expect(libre.code, libre.stderr).toBe(0)
    expect(libre.lineas).toContain('LT|7s')
  }, 40_000)

  it('K7. el rollback de la 0307 conserva el permiso cambiado después y repone los demás', async () => {
    const privilegios = (t: string) => `
      SELECT '${t}|' || coalesce(string_agg(a.privilege_type, ',' ORDER BY a.privilege_type), '')
        FROM pg_class c, aclexplode(c.relacl) a
       WHERE c.oid = 'public.${t}'::regclass AND a.grantee = 'authenticated'::regrole
         AND a.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');`
    const r = await ensayo(
      // Después de la 0307, alguien abrió solo INSERT en una tabla y cerró UPDATE en una que ella dejó abierta.
      'GRANT INSERT ON public.drivers TO authenticated;',
      'REVOKE UPDATE ON public.menu_items FROM authenticated;',
      rollback('0307'),
      privilegios('drivers'),
      privilegios('menu_items'),
      privilegios('orders'),
    )
    expect(r.code, r.stderr).toBe(0)
    expect(r.lineas).toEqual([
      'drivers|INSERT',
      'menu_items|DELETE,INSERT',
      'orders|DELETE,INSERT,TRUNCATE,UPDATE',
    ])
    expect(r.stderr).toMatch(/drivers.*se conserva/)
    expect(r.stderr).toMatch(/menu_items.*se conserva/)
  })
})

describe('0308 con la tabla de negocios bloqueada (CAX-A-004)', () => {
  it.each([
    'SHARE',
    'ACCESS EXCLUSIVE',
  ])('K8. con un bloqueo %s falla en el acto, no cambia nada, suelta los cargos y el reintento corrige', async (modo) => {
    const w = await seedLedgerWorld()
    mundos.push(w)
    await db.from('businesses').update({ balance_due: 7 }).eq('id', w.businessId)

    const { terminado } = await sesionRetenida(
      'k8',
      `LOCK TABLE public.businesses IN ${modo} MODE; SELECT pg_sleep(6);`,
      'ROLLBACK',
    )
    const r = await ensayo('SET LOCAL lock_timeout = 0;', migracion('0308'))
    expect(r.code, 'debió fallar por sí sola').not.toBe(0)
    expect(r.stderr).toMatch(/could not obtain lock on relation "public.businesses"/)
    expect(r.ms, 'esperó con el libro tomado').toBeLessThan(4000)
    // El libro quedó libre aunque la otra sesión siga con los negocios.
    const libro = await ensayo(
      'LOCK TABLE public.business_charges IN ACCESS EXCLUSIVE MODE NOWAIT;',
    )
    expect(libro.code, libro.stderr).toBe(0)
    await terminado

    const saldo = `SELECT 'SALDO|' || balance_due FROM public.businesses WHERE id = '${w.businessId}';`
    expect((await psql(saldo)).lineas).toContain('SALDO|7.00')
    const otra = await ensayo(
      `SET LOCAL lock_timeout = '7s';`,
      migracion('0308'),
      saldo,
      `SELECT 'LT|' || current_setting('lock_timeout');`,
    )
    expect(otra.code, otra.stderr).toBe(0)
    expect(otra.lineas).toContain('SALDO|0.00')
    expect(otra.lineas).toContain('LT|7s')
  }, 40_000)
})

describe('capturar la preimagen cuando la clave todavía no existe (CAX-A-005)', () => {
  const CASOS = [
    {
      numero: '0304',
      key: 'payment_block_window_hours',
      item: 'app_settings.payment_block_window_hours',
      valor: '48',
      leer: `SELECT 'V|' || value::text FROM public.app_settings WHERE key = 'payment_block_window_hours';`,
    },
    {
      numero: '0305',
      key: 'timers',
      item: 'app_settings.timers.validationMinutes',
      valor: '{"validationMinutes": 12}',
      leer: `SELECT 'V|' || (value ->> 'validationMinutes') FROM public.app_settings WHERE key = 'timers';`,
    },
  ]
  const upsert = (c: (typeof CASOS)[number]) =>
    `INSERT INTO public.app_settings (key, value) VALUES ('${c.key}', '${c.valor}')
       ON CONFLICT (key) DO UPDATE SET value = excluded.value;`
  const sinPreimagen = (n: string) =>
    `DELETE FROM public.migration_preimages WHERE migration = '${n}';`
  const preimagen = (c: (typeof CASOS)[number]) =>
    `SELECT 'P|' || existed || '|' || coalesce(value::text, '-') FROM public.migration_preimages
      WHERE migration = '${c.numero}' AND item = '${c.item}';`
  const final = (c: (typeof CASOS)[number]) => (c.numero === '0304' ? 'V|48' : 'V|12')

  /** Quita la clave de verdad mientras dura la prueba y la repone después. */
  async function sinClave(c: (typeof CASOS)[number], probar: () => Promise<void>) {
    const { data: antes } = await db.from('app_settings').select('*').eq('key', c.key)
    expect(antes).toHaveLength(1)
    try {
      await db.from('app_settings').delete().eq('key', c.key)
      await probar()
    } finally {
      const { error } = await db.from('app_settings').upsert(antes ?? [])
      expect(error).toBeNull()
    }
  }

  it.each(
    CASOS,
  )('K9a. $numero: quien la crea entre la captura y el cambio espera, y su valor no se pierde', async (c) => {
    await sinClave(c, async () => {
      const conBarrera = conPausa(
        migracion(c.numero),
        'insert into public.app_settings (key, value)',
        'SELECT pg_sleep(3);',
      )
      const aplicar = ensayo(
        `SET LOCAL application_name = 'k9a';`,
        sinPreimagen(c.numero),
        conBarrera,
        preimagen(c),
      )
      await dormida('k9a')
      const otra = await psql(upsert(c))
      const r = await aplicar
      expect(r.code, r.stderr).toBe(0)
      expect(otra.code, otra.stderr).toBe(0)
      // La preimagen dice «no existía» y es cierto: la otra sesión no confirmó hasta que esto terminó.
      expect(r.lineas).toContain('P|false|-')
      expect(otra.ms, 'confirmó entre la captura y el cambio').toBeGreaterThan(1500)
      expect((await psql(c.leer)).lineas).toEqual([final(c)])
    })
  }, 40_000)

  it.each(
    CASOS,
  )('K9b. $numero: si ya la estaban creando, la espera, la guarda y el rollback la devuelve', async (c) => {
    await sinClave(c, async () => {
      const { terminado } = await sesionRetenida('k9b', upsert(c))
      const r = await ensayo(
        `SET LOCAL lock_timeout = '7s';`,
        sinPreimagen(c.numero),
        migracion(c.numero),
        `SELECT 'LT|' || current_setting('lock_timeout');`,
        preimagen(c),
        rollback(c.numero),
        c.leer,
      )
      await terminado
      expect(r.code, r.stderr).toBe(0)
      expect(r.lineas).toEqual(['LT|7s', `P|true|${final(c).slice(2)}`, final(c)])
    })
  }, 40_000)

  it.each([
    '0304',
    '0305',
  ])('K9c. la %s no espera más de lo previsto a quien está cambiando la configuración', async (numero) => {
    const { terminado } = await sesionRetenida(
      'k9c',
      `UPDATE public.app_settings SET value = value WHERE key = 'delivery_bands'; SELECT pg_sleep(13);`,
      'ROLLBACK',
    )
    const r = await ensayo(migracion(numero))
    await terminado
    expect(r.code, 'debió fallar por sí sola').not.toBe(0)
    expect(r.stderr).toMatch(/lock timeout/i)
    expect(r.ms).toBeLessThan(13_000)
  }, 40_000)
})

describe('permisos que otra sesión cambia a la vez (CAX-A2-003 y CAX-A-005)', () => {
  const POR_DEFECTO = 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public'
  const TABLA = {
    caso: 'una tabla',
    cambio: 'REVOKE UPDATE ON public.menu_items FROM authenticated;',
    deshacer: 'GRANT UPDATE ON public.menu_items TO authenticated;',
    leer: `SELECT 'ACL|' || has_table_privilege('authenticated', 'public.menu_items', 'UPDATE');`,
    antes: 'ACL|true',
    despues: 'ACL|false',
    // Dentro del bucle: solo se detiene en esa tabla, ya leída y comparada.
    marca: "    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %s FROM",
    pausa: "    IF v_rel = 'public.menu_items'::regclass THEN PERFORM pg_sleep(3); END IF;",
  }
  const DEFECTO = {
    caso: 'los privilegios por defecto',
    cambio: `${POR_DEFECTO} GRANT INSERT ON TABLES TO authenticated;`,
    deshacer: `${POR_DEFECTO} REVOKE INSERT ON TABLES FROM authenticated;`,
    leer: `SELECT 'ACL|' || EXISTS (SELECT 1 FROM pg_default_acl d, aclexplode(d.defaclacl) a
      WHERE d.defaclrole = 'postgres'::regrole AND d.defaclnamespace = 'public'::regnamespace
        AND d.defaclobjtype = 'r' AND a.grantee = 'authenticated'::regrole AND a.privilege_type = 'INSERT');`,
    antes: 'ACL|false',
    despues: 'ACL|true',
    marca: `  ${POR_DEFECTO}\n    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLES FROM anon, authenticated;`,
    pausa: '  PERFORM pg_sleep(3);',
  }
  const valor = async (leer: string) => (await psql(leer)).lineas

  it.each([
    TABLA,
    DEFECTO,
  ])('K10a. entre la lectura y el primer DCL nadie cambia $caso: espera y se conserva', async (c) => {
    expect(await valor(c.leer)).toEqual([c.antes])
    try {
      const revertir = ensayo(
        `SET LOCAL application_name = 'k10a';`,
        conPausa(rollback('0307'), c.marca, c.pausa),
      )
      await dormida('k10a')
      const otra = await psql(c.cambio)
      const r = await revertir
      expect(r.code, r.stderr).toBe(0)
      expect(otra.code, otra.stderr).toBe(0)
      expect(otra.ms, 'confirmó entre la lectura y el DCL').toBeGreaterThan(1500)
      expect(await valor(c.leer)).toEqual([c.despues])
    } finally {
      expect((await psql(c.deshacer)).code).toBe(0)
    }
  }, 40_000)

  it.each([
    TABLA,
    DEFECTO,
  ])('K10b. si ya estaban cambiando $caso, el rollback aborta entero y el cambio se queda', async (c) => {
    try {
      const { terminado } = await sesionRetenida('k10b', c.cambio)
      const r = await ensayo(rollback('0307'))
      await terminado
      expect(r.code, 'debió abortar').not.toBe(0)
      expect(r.stderr).toMatch(/tuple concurrently updated/)
      expect(await valor(c.leer)).toEqual([c.despues])
      // Al repetirlo ve el cambio y lo conserva.
      const otra = await ensayo(rollback('0307'), c.leer)
      expect(otra.code, otra.stderr).toBe(0)
      expect(otra.lineas).toEqual([c.despues])
      expect(otra.stderr).toMatch(/se conserva lo que hay/)
    } finally {
      expect((await psql(c.deshacer)).code).toBe(0)
    }
  }, 40_000)

  it.each([
    ['el rollback de la 0307', () => rollback('0307')],
    ['la 0307', () => migracion('0307')],
  ])(
    'K10c. %s no espera más de lo previsto a un permiso sin confirmar',
    async (_caso, sql) => {
      const { terminado } = await sesionRetenida(
        'k10c',
        `${TABLA.cambio} SELECT pg_sleep(13);`,
        'ROLLBACK',
      )
      const r = await ensayo(sql())
      await terminado
      expect(r.code, 'debió fallar por sí sola').not.toBe(0)
      expect(r.stderr).toMatch(/lock timeout/i)
      expect(r.ms).toBeLessThan(13_000)
      expect(await valor(TABLA.leer)).toEqual([TABLA.antes])
    },
    40_000,
  )

  it.each([
    TABLA,
    DEFECTO,
  ])('K11. entre la captura de la 0307 y su REVOKE nadie cambia $caso', async (c) => {
    try {
      const aplicar = ensayo(
        `SET LOCAL application_name = 'k11';`,
        `DELETE FROM public.migration_preimages WHERE migration = '0307';`,
        conPausa(migracion('0307'), '-- 1 · Fuera la escritura directa.', 'SELECT pg_sleep(3);'),
      )
      await dormida('k11')
      const otra = await psql(c.cambio)
      const r = await aplicar
      expect(r.code, r.stderr).toBe(0)
      expect(otra.code, otra.stderr).toBe(0)
      expect(otra.ms, 'confirmó entre la captura y el REVOKE').toBeGreaterThan(1500)
      expect(await valor(c.leer)).toEqual([c.despues])
    } finally {
      expect((await psql(c.deshacer)).code).toBe(0)
    }
  }, 40_000)

  it('K11b. una tabla creada entre la captura y el REVOKE no pierde permisos sin preimagen: la 0307 se niega', async () => {
    const r = await ensayo(
      `DELETE FROM public.migration_preimages WHERE migration = '0307';`,
      conPausa(
        migracion('0307'),
        '-- 1 · Fuera la escritura directa.',
        'CREATE TABLE public.k11_nueva (id int);',
      ),
    )
    expect(r.code).not.toBe(0)
    expect(r.stderr).toMatch(/0307: public\.k11_nueva se creó mientras se aplicaba/)
  })

  describe('K13. escritura que el REVOKE borraría sin guardar, o no podría quitar', () => {
    const TABLA_NUEVA = 'CREATE TABLE public.k13_nueva (id int, nota text);'
    it.each([
      'INSERT',
      'UPDATE',
    ])('K13a. un permiso de %s por columna: no está en la preimagen', async (privilegio) => {
      const r = await ensayo(
        `${TABLA_NUEVA} GRANT ${privilegio} (nota) ON public.k13_nueva TO authenticated;`,
        migracion('0307'),
      )
      expect(r.code, 'debió negarse').not.toBe(0)
      expect(r.stderr).toMatch(/0307: .*por columna.*public\.k13_nueva\.nota/)
    })

    it('K13b. un permiso de LECTURA por columna no estorba, y sigue', async () => {
      const r = await ensayo(
        `${TABLA_NUEVA} REVOKE ALL ON public.k13_nueva FROM anon; GRANT SELECT (nota) ON public.k13_nueva TO anon;`,
        migracion('0307'),
        `SELECT 'LEE|' || has_column_privilege('anon', 'public.k13_nueva', 'nota', 'SELECT');`,
      )
      expect(r.code, r.stderr).toBe(0)
      expect(r.lineas).toEqual(['LEE|true'])
    })

    it.each([
      ['para PUBLIC', 'GRANT INSERT ON public.k13_nueva TO PUBLIC;'],
      ['por columna para PUBLIC', 'GRANT UPDATE (nota) ON public.k13_nueva TO PUBLIC;'],
    ])('K13c. un permiso %s, que el REVOKE no quita: se niega', async (_caso, permiso) => {
      const r = await ensayo(`${TABLA_NUEVA} ${permiso}`, migracion('0307'))
      expect(r.code, 'debió negarse').not.toBe(0)
      expect(r.stderr).toMatch(/0307: .*public\.k13_nueva.*siguen/)
    })

    it('K13d. una tabla de otro dueño, donde el REVOKE solo avisa: se niega', async () => {
      const crear = `CREATE TABLE public.k13_ajena (id int); GRANT ALL ON public.k13_ajena TO anon, authenticated, postgres;`
      expect((await psql(crear, 'supabase_admin')).code).toBe(0)
      try {
        const r = await ensayo(migracion('0307'))
        expect(r.code, 'debió negarse').not.toBe(0)
        expect(r.stderr).toMatch(/0307: .*public\.k13_ajena \(dueño supabase_admin\).*siguen/)
      } finally {
        expect((await psql('DROP TABLE public.k13_ajena;', 'supabase_admin')).code).toBe(0)
      }
    })
  })

  describe('K14. permisos por columna que otra sesión da a la vez', () => {
    const DAR = 'GRANT UPDATE (customer_name) ON public.orders TO authenticated;'
    const QUITAR = 'REVOKE UPDATE (customer_name) ON public.orders FROM authenticated;'
    const TIENE = `SELECT 'COL|' || has_column_privilege('authenticated', 'public.orders', 'customer_name', 'UPDATE');`
    /** Repetir la 0307 sobre la base al día no cambia nada: aquí sí se confirma, que es donde se perdía el permiso. */
    const confirmada = (app: string, sql: string) =>
      psql(`BEGIN; SET LOCAL application_name = '${app}'; ${sql} COMMIT;`)
    const DURMIENDO = 'SELECT pg_sleep(3);'

    afterEach(async () => {
      expect((await psql(QUITAR)).code).toBe(0)
    })

    it.each([
      [
        'entre el control de columnas y el REVOKE',
        () =>
          conPausa(
            migracion('0307'),
            'revoke insert, update, delete, truncate on all tables in schema public from anon;',
            DURMIENDO,
          ),
      ],
      ['entre el último control y el COMMIT', () => `${migracion('0307')} ${DURMIENDO}`],
    ])(
      'K14a. dado %s: no se confirma uno que se vaya a perder',
      async (_caso, sql) => {
        const aplicar = confirmada('k14a', sql())
        await dormida('k14a')
        const otra = await psql(DAR)
        const r = await aplicar
        expect(r.code, r.stderr).toBe(0)
        // Confirmado y conservado, o rechazado: nunca «dado» para quien lo dio y borrado por la 0307.
        const [queda] = await valor(TIENE)
        expect({ dado: otra.code === 0, queda }).toEqual({ dado: false, queda: 'COL|false' })
        expect(otra.stderr).toMatch(/tuple concurrently updated/)
        expect(otra.ms, 'no esperó').toBeGreaterThan(1500)
        // Repetido después, entra.
        expect((await psql(DAR)).code).toBe(0)
        expect(await valor(TIENE)).toEqual(['COL|true'])
      },
      40_000,
    )

    it('K14b. dado antes y confirmado mientras la 0307 lo espera: aborta entera, el permiso se queda y al repetirla lo nombra', async () => {
      const { terminado } = await sesionRetenida('k14b', DAR)
      const r = await confirmada('k14b-2', migracion('0307'))
      await terminado
      expect(r.code, 'debió abortar').not.toBe(0)
      expect(r.stderr).toMatch(/tuple concurrently updated/)
      expect(await valor(TIENE)).toEqual(['COL|true'])
      const otra = await ensayo(migracion('0307'))
      expect(otra.code).not.toBe(0)
      expect(otra.stderr).toMatch(/0307: .*por columna.*public\.orders\.customer_name/)
    }, 40_000)

    it('K14c. sin confirmar durante más de 10 s: la 0307 falla por su límite', async () => {
      const { terminado } = await sesionRetenida('k14c', `${DAR} SELECT pg_sleep(13);`, 'ROLLBACK')
      const r = await ensayo(migracion('0307'))
      await terminado
      expect(r.code, 'debió fallar por sí sola').not.toBe(0)
      expect(r.stderr).toMatch(/lock timeout/i)
      expect(r.ms).toBeLessThan(13_000)
    }, 40_000)

    it('K14d. tomar las columnas deja cada permiso exactamente igual, también los del dueño y los de columnas del sistema', async () => {
      const FOTO = `SELECT 'ACL|' || md5(string_agg(concat_ws(' ', a.attrelid, a.attnum, a.attacl::text), ',' ORDER BY a.attrelid, a.attnum))
          || '|' || count(a.attacl)
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f');`
      const r = await ensayo(
        `CREATE TABLE public."K14 rara" (id int, "Con Mayúsculas" text, del_duenio text, con_opcion text, quitada int);
         ALTER TABLE public."K14 rara" DROP COLUMN quitada;
         GRANT SELECT (del_duenio), UPDATE (del_duenio) ON public."K14 rara" TO postgres;
         GRANT SELECT (con_opcion) ON public."K14 rara" TO service_role WITH GRANT OPTION;
         GRANT SELECT ("Con Mayúsculas", ctid) ON public."K14 rara" TO anon;
         CREATE VIEW public.k14_vista WITH (security_invoker = true) AS SELECT id FROM public."K14 rara";
         GRANT SELECT (id) ON public.k14_vista TO anon;`,
        FOTO,
        migracion('0307'),
        FOTO,
      )
      expect(r.code, r.stderr).toBe(0)
      expect(r.lineas).toHaveLength(2)
      expect(r.lineas[1]).toBe(r.lineas[0])
      expect(Number(r.lineas[0]?.split('|')[2])).toBeGreaterThanOrEqual(5)
    })

    it('K14e. con las columnas tomadas, leer y escribir datos no espera', async () => {
      const aplicar = ensayo(`SET LOCAL application_name = 'k14e';`, migracion('0307'), DURMIENDO)
      await dormida('k14e')
      const datos = await psql(`BEGIN;
        SELECT count(*) >= 0 FROM public.orders;
        UPDATE public.app_settings SET value = value WHERE key = 'timers';
        INSERT INTO public.creation_idempotency (user_id, scope, key, request_hash)
          VALUES ('${FIXTURES.CUSTOMER_USER_ID}', 'create_order', '${crypto.randomUUID()}', 'k');
        ROLLBACK;`)
      const r = await aplicar
      expect(r.code, r.stderr).toBe(0)
      expect(datos.code, datos.stderr).toBe(0)
      expect(datos.ms, 'esperó a la 0307').toBeLessThan(1500)
    }, 40_000)

    it('K14f. una columna renombrada entre leerla y tomarla: aborta entera', async () => {
      expect((await psql('CREATE TABLE public.k14_nueva (a int, b int);')).code).toBe(0)
      try {
        const aplicar = ensayo(
          `SET LOCAL application_name = 'k14f';`,
          conPausa(
            migracion('0307'),
            "  execute format('grant select (%s) on table %s to %s', v_todas, v_rel, v_dueno);",
            "  if v_rel = 'public.k14_nueva' then perform pg_sleep(3); end if;",
          ),
        )
        await dormida('k14f')
        // Los nombres siguen existiendo, pero son otras columnas.
        const otra = await psql(`BEGIN; ALTER TABLE public.k14_nueva RENAME a TO c;
          ALTER TABLE public.k14_nueva RENAME b TO a; ALTER TABLE public.k14_nueva RENAME c TO b; COMMIT;`)
        const r = await aplicar
        expect(otra.code, otra.stderr).toBe(0)
        expect(r.code, 'debió abortar entera').not.toBe(0)
        expect(r.stderr).toMatch(
          /cambiaron los permisos por columna de public\.k14_nueva|tuple concurrently updated/,
        )
      } finally {
        expect((await psql('DROP TABLE public.k14_nueva;')).code).toBe(0)
      }
    }, 40_000)

    it('K14g. el rollback conserva un permiso por columna dado después de la 0307', async () => {
      const r = await ensayo(DAR, rollback('0307'), TIENE)
      expect(r.code, r.stderr).toBe(0)
      expect(r.lineas).toEqual(['COL|true'])
      expect(r.stderr).toMatch(/escritura de (public\.)?orders cambiaron después; se conserva/)
    })

    it('K14h. dado entre que el rollback lee la tabla y su REVOKE: espera y se conserva', async () => {
      const aplicar = ensayo(
        `SET LOCAL application_name = 'k14h';`,
        conPausa(
          rollback('0307'),
          TABLA.marca,
          "    IF v_rel = 'public.orders'::regclass THEN PERFORM pg_sleep(3); END IF;",
        ),
      )
      await dormida('k14h')
      const otra = await psql(DAR)
      const r = await aplicar
      expect(r.code, r.stderr).toBe(0)
      expect(otra.code, otra.stderr).toBe(0)
      expect(otra.ms, 'confirmó entre la lectura y el REVOKE').toBeGreaterThan(1500)
      expect(await valor(TIENE)).toEqual(['COL|true'])
    }, 40_000)
  })

  it('K14i. el rollback repone también cuando antes no había privilegios por defecto', async () => {
    const r = await ensayo(
      `UPDATE public.migration_preimages SET existed = false, value = NULL
         WHERE migration = '0307' AND item = 'default_acl:postgres:public:r';`,
      rollback('0307'),
    )
    expect(r.code, r.stderr).toBe(0)
  })

  describe('K15. privilegios por defecto que abrirían las tablas nuevas (CAX-AI-001)', () => {
    const GLOBAL = 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres'
    /** La primera consulta de `deploy.md` §0.2 sobre los privilegios por defecto, tal cual está escrita. */
    const guia = readFileSync(join(SUPABASE_DIR, '../Docs/operacion/deploy.md'), 'utf8')
    const consulta = guia.split('-- Privilegios por defecto')[1]?.split('```')[0] ?? ''
    const consultaPrevia = `-- ${consulta}`

    it.each([
      ['globales para authenticated', `${GLOBAL} GRANT INSERT ON TABLES TO authenticated;`],
      ['globales para anon', `${GLOBAL} GRANT TRUNCATE ON TABLES TO anon;`],
      ['globales para PUBLIC', `${GLOBAL} GRANT UPDATE ON TABLES TO PUBLIC;`],
      ['de `public` para PUBLIC', `${GLOBAL} IN SCHEMA public GRANT DELETE ON TABLES TO PUBLIC;`],
    ])('K15a. %s: una tabla nueva nacería abierta, así que se niega y la consulta previa lo ve', async (_caso, abrir) => {
      const r = await ensayo(abrir, consultaPrevia, migracion('0307'))
      expect(r.code, 'debió negarse').not.toBe(0)
      expect(r.stderr).toMatch(/0307: los privilegios por defecto de postgres/)
      expect(r.lineas).toHaveLength(1)

      // El daño que evita: sin la negativa, esto es lo que recibe la tabla siguiente.
      const abierta = await ensayo(
        `${abrir} CREATE TABLE public.k15_nueva (id int);`,
        `SELECT 'ABIERTA|' || bool_or(has_table_privilege(rol, 'public.k15_nueva', p))
           FROM unnest(ARRAY['anon', 'authenticated']) rol, unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;`,
      )
      expect(abierta.lineas).toEqual(['ABIERTA|true'])
    })

    // Lo que dice `deploy.md` para salir de ahí: `quitar` va en la migración y `reponer`, en su rollback.
    const ACL = `SELECT 'ACL|' || d.defaclnamespace || '|' || x.grantee || '|' || x.privilege_type || '|' || x.is_grantable
      FROM pg_default_acl d, aclexplode(d.defaclacl) x WHERE d.defaclrole = 'postgres'::regrole AND d.defaclobjtype = 'r'
      ORDER BY 1;`
    it.each([
      ['globales', `${GLOBAL} GRANT INSERT, TRUNCATE ON TABLES TO authenticated;`, 1],
      [
        'globales, con permiso de darlos',
        `${GLOBAL} GRANT UPDATE ON TABLES TO anon WITH GRANT OPTION;`,
        1,
      ],
      [
        'globales y de `public` para PUBLIC',
        `${GLOBAL} GRANT SELECT, INSERT ON TABLES TO PUBLIC; ${GLOBAL} IN SCHEMA public GRANT DELETE ON TABLES TO PUBLIC;`,
        2,
      ],
    ])('K15c. %s: con el SQL que da la guía la 0307 entra, y el de reponer los deja como estaban', async (_caso, abrir, filas) => {
      const vistas = (await ensayo(abrir, consultaPrevia)).lineas.map((l) => l.split('|'))
      expect(vistas).toHaveLength(filas)
      const quitar = vistas.map((f) => f[3]).join('\n')
      const reponer = vistas.map((f) => f[4]).join('\n')
      expect(quitar).toMatch(/^alter default privileges for role postgres /)

      const entra = await ensayo(abrir, quitar, consultaPrevia, migracion('0307'))
      expect(entra.code, entra.stderr).toBe(0)
      expect(entra.lineas).toEqual([])

      const antes = await ensayo(abrir, ACL)
      const despues = await ensayo(abrir, quitar, reponer, ACL)
      expect(despues.code, despues.stderr).toBe(0)
      expect(antes.lineas.length).toBeGreaterThan(0)
      expect(despues.lineas).toEqual(antes.lineas)
    })

    it('K15d. uno legítimo en otro esquema se cambia por el de ese esquema: allí sigue y en `public` no', async () => {
      const enSuEsquema =
        guia.match(/^ *alter default privileges .* in schema <esquema> grant .*;$/m)?.[0] ?? ''
      expect(enSuEsquema).not.toBe('')
      const r = await ensayo(
        `CREATE SCHEMA k15_otro; ${GLOBAL} GRANT INSERT ON TABLES TO authenticated;`,
        enSuEsquema
          .replace('<esquema>', 'k15_otro')
          .replace('<permisos>', 'insert')
          .replace('<para>', 'authenticated'),
        `${GLOBAL} REVOKE INSERT ON TABLES FROM authenticated;`,
        migracion('0307'),
        'CREATE TABLE k15_otro.t (id int); CREATE TABLE public.k15_nueva (id int);',
        `SELECT t || '|' || has_table_privilege('authenticated', t, 'INSERT') FROM unnest(ARRAY['k15_otro.t', 'public.k15_nueva']) t;`,
      )
      expect(r.code, r.stderr).toBe(0)
      expect(r.lineas).toEqual(['k15_otro.t|true', 'public.k15_nueva|false'])
    })

    it('K15b. los globales de lectura, o de escritura para service_role, no estorban; sin ellos la consulta sale vacía', async () => {
      const r = await ensayo(
        `${GLOBAL} GRANT SELECT ON TABLES TO anon; ${GLOBAL} GRANT INSERT ON TABLES TO service_role;`,
        consultaPrevia,
        migracion('0307'),
      )
      expect(r.code, r.stderr).toBe(0)
      expect(r.lineas).toEqual([])
    })
  })

  describe('K12. tablas y vistas que aparecen, desaparecen o cambian de nombre mientras corre la 0307', () => {
    const SIN_PREIMAGEN = `DELETE FROM public.migration_preimages WHERE migration = '0307';`
    const TRAS_ENUMERAR =
      '  alter default privileges for role postgres in schema public grant select on tables to postgres;'
    const ANTES_DEL_REVOKE = '-- 1 · Fuera la escritura directa.'

    afterEach(async () => {
      const r = await psql(`DROP VIEW IF EXISTS public.k12_vista;
        DROP TABLE IF EXISTS public.k12_nueva, public.k12_vieja, public.k12_madre;`)
      expect(r.code, r.stderr).toBe(0)
    })

    it.each([
      ['una tabla', 'SELECT 1;', 'CREATE TABLE public.k12_nueva (id int);', 'k12_nueva'],
      [
        'una vista',
        'SELECT 1;',
        'CREATE VIEW public.k12_vista WITH (security_invoker = true) AS SELECT 1 AS uno;',
        'k12_vista',
      ],
      [
        'una partición',
        // Ya con una partición: la primera de todas cambia la fila de la madre y tendría que esperar.
        `CREATE TABLE public.k12_madre (id int) PARTITION BY LIST (id);
         CREATE TABLE public.k12_vieja PARTITION OF public.k12_madre FOR VALUES IN (2);`,
        'CREATE TABLE public.k12_nueva PARTITION OF public.k12_madre FOR VALUES IN (1);',
        'k12_nueva',
      ],
    ])(
      'K12a. %s creada tras enumerar, con su permiso cambiado antes del REVOKE',
      async (_caso, antes, crear, nombre) => {
        expect((await psql(antes)).code).toBe(0)
        const aplicar = ensayo(
          `SET LOCAL application_name = 'k12a-1';`,
          SIN_PREIMAGEN,
          conPausa(
            conPausa(migracion('0307'), TRAS_ENUMERAR, '  perform pg_sleep(3);'),
            ANTES_DEL_REVOKE,
            `SET LOCAL application_name = 'k12a-2'; SELECT pg_sleep(3);`,
          ),
        )
        await dormida('k12a-1')
        const creada = await psql(`${crear} GRANT INSERT ON public.${nombre} TO authenticated;`)
        await dormida('k12a-2')
        const cambio = await psql(`REVOKE INSERT ON public.${nombre} FROM authenticated;`)
        const r = await aplicar
        expect(creada.code, creada.stderr).toBe(0)
        expect(cambio.code, cambio.stderr).toBe(0)
        expect(r.code, 'debió abortar entera').not.toBe(0)
        expect(r.stderr).toContain(`0307: public.${nombre} se creó mientras se aplicaba`)

        // Al repetirla entra, con el permiso que dejó la otra sesión.
        const otra = await ensayo(
          SIN_PREIMAGEN,
          migracion('0307'),
          `SELECT 'INSERT|' || EXISTS (
           SELECT 1 FROM public.migration_preimages p, jsonb_array_elements_text(p.value) x, aclexplode(ARRAY[x::aclitem]) a
            WHERE p.migration = '0307' AND p.item = 'relacl:public.${nombre}'
              AND a.grantee = 'authenticated'::regrole AND a.privilege_type = 'INSERT');`,
        )
        expect(otra.code, otra.stderr).toBe(0)
        expect(otra.lineas).toEqual(['INSERT|false'])
      },
      40_000,
    )

    it('K12b. una tabla creada y todavía sin confirmar: quedaría abierta, así que se niega', async () => {
      const { terminado } = await sesionRetenida(
        'k12b',
        'CREATE TABLE public.k12_nueva (id int); SELECT pg_sleep(6);',
      )
      const r = await ensayo(SIN_PREIMAGEN, migracion('0307'))
      await terminado
      expect(r.code, 'debió abortar entera').not.toBe(0)
      expect(r.stderr).toMatch(/0307: otra sesión está creando algo en `public`/)
      const otra = await ensayo(SIN_PREIMAGEN, migracion('0307'))
      expect(otra.code, otra.stderr).toBe(0)
    }, 40_000)

    it.each([
      ['borrada', 'DROP TABLE public.k12_nueva;', /"public\.k12_nueva" does not exist/],
      [
        'renombrada',
        'ALTER TABLE public.k12_nueva RENAME TO k12_vieja;',
        /"public\.k12_nueva" does not exist/,
      ],
      [
        'renombrada, con otra nueva en su nombre',
        'BEGIN; ALTER TABLE public.k12_nueva RENAME TO k12_vieja; CREATE TABLE public.k12_nueva (id int); COMMIT;',
        /0307: public\.k12_nueva cambió mientras se aplicaba/,
      ],
    ])(
      'K12c. una tabla ya enumerada y %s antes de tomarla: aborta entera',
      async (_caso, cambio, motivo) => {
        expect((await psql('CREATE TABLE public.k12_nueva (id int);')).code).toBe(0)
        const aplicar = ensayo(
          `SET LOCAL application_name = 'k12c';`,
          SIN_PREIMAGEN,
          conPausa(
            migracion('0307'),
            "    execute format('grant select on table %s to %s', r.rel, r.dueno);",
            "    if r.rel = 'public.k12_nueva' then perform pg_sleep(3); end if;",
          ),
        )
        await dormida('k12c')
        const otra = await psql(cambio)
        const r = await aplicar
        expect(otra.code, otra.stderr).toBe(0)
        expect(r.code, 'debió abortar entera').not.toBe(0)
        expect(r.stderr).toMatch(motivo)
      },
      40_000,
    )

    it.each([
      ['renombrar', 'ALTER TABLE public.k12_nueva RENAME TO k12_vieja;'],
      ['borrar', 'DROP TABLE public.k12_nueva;'],
    ])(
      'K12d. una tabla ya tomada no se puede %s hasta que termina',
      async (_caso, cambio) => {
        expect((await psql('CREATE TABLE public.k12_nueva (id int);')).code).toBe(0)
        const aplicar = ensayo(
          `SET LOCAL application_name = 'k12d';`,
          SIN_PREIMAGEN,
          conPausa(migracion('0307'), ANTES_DEL_REVOKE, 'SELECT pg_sleep(3);'),
        )
        await dormida('k12d')
        const otra = await psql(cambio)
        const r = await aplicar
        expect(r.code, r.stderr).toBe(0)
        expect(otra.ms, 'cambió a mitad').toBeGreaterThan(1500)
      },
      40_000,
    )

    it('K12f. LÍMITE: una tabla creada entre el último control y el COMMIT no espera; la encuentra la consulta de después', async () => {
      const despues = readFileSync(join(SUPABASE_DIR, '../Docs/operacion/deploy.md'), 'utf8')
        .split('**Después del push**')[1]
        ?.split('```sql')[1]
        ?.split('```')[0]
      const aplicar = psql(
        `BEGIN; SET LOCAL application_name = 'k12f'; ${migracion('0307')} SELECT pg_sleep(3); COMMIT;`,
      )
      await dormida('k12f')
      const otra = await psql('CREATE TABLE public.k12_nueva (id int);')
      const r = await aplicar
      expect(otra.code, otra.stderr).toBe(0)
      expect(otra.ms, 'esperó: el límite declarado en la 0307 ya no existe').toBeLessThan(1500)
      expect(r.code, r.stderr).toBe(0)
      expect((await valor(despues ?? '')).map((l) => l.split('|')[0])).toEqual(['k12_nueva'])
    }, 40_000)

    it('K12e. el rollback tampoco repone permisos si le cambian la tabla antes de tomarla', async () => {
      expect((await psql('CREATE TABLE public.k12_nueva (id int);')).code).toBe(0)
      const revertir = ensayo(
        `SET LOCAL application_name = 'k12e';`,
        `INSERT INTO public.migration_preimages (migration, item, existed, value)
           VALUES ('0307', 'relacl:public.k12_nueva', true, '["anon=a/postgres"]');`,
        conPausa(
          rollback('0307'),
          "    EXECUTE format('GRANT SELECT ON TABLE %s TO %s', v_rel,",
          "    IF r.item = 'relacl:public.k12_nueva' THEN PERFORM pg_sleep(3); END IF;",
        ),
      )
      await dormida('k12e')
      const otra = await psql(
        'BEGIN; ALTER TABLE public.k12_nueva RENAME TO k12_vieja; CREATE TABLE public.k12_nueva (id int); COMMIT;',
      )
      const r = await revertir
      expect(otra.code, otra.stderr).toBe(0)
      expect(r.code, 'debió abortar entero').not.toBe(0)
      expect(r.stderr).toMatch(/Rollback 0307: public\.k12_nueva cambió mientras se revertía/)
    }, 40_000)
  })
})
