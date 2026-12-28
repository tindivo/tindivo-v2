/**
 * Cerrar la sesión corta los avisos de ese aparato en el SERVIDOR (0312, CAX-B-009), en la web y en las apps, aunque
 * fallen o no se pidan las bajas. Los registros de antes de la 0312, sin sesión apuntada, se van cuando a la cuenta no le
 * queda ninguna (0315). Aquí solo se llama al `/logout`, menos en la prueba de `DELETE { all: true }`.
 *
 * Todo real contra la base local: sesiones de GoTrue, rutas de la API y las filas que lee `send-push`. Sin fila no hay
 * envío. Los endpoints llevan el prefijo que barre `push-subscriptions.integration.test.ts`.
 */
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { localClient } from './helpers/local-db'
import { psql, sesionRetenida } from './helpers/psql-session'

// Llaves del stack local de la CLI: públicas y documentadas, como en `push-subscriptions.integration.test.ts`.
const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
process.env.NEXT_PUBLIC_SUPABASE_URL ??= LOCAL_URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= LOCAL_ANON_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY ??=
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'

import { PUT } from '../../app/api/v1/push/devices/[installId]/route'
import { GET as ME } from '../../app/api/v1/push/subscriptions/me/route'
import { DELETE, POST } from '../../app/api/v1/push/subscriptions/route'

const PREFIJO = `https://fcm.googleapis.com/fcm/send/test-push-sesion-${Date.now()}`
const TELEFONO = `${PREFIJO}-telefono`
const OTRO = `${PREFIJO}-otro`
const URL_API = 'http://localhost:3001/api/v1/push/subscriptions'
const CLAVE = 'test-password-12345'
const correos = ['a', 'b'].map((x) => `test-push-sesion-${Date.now()}-${x}@integration.local`)
const ids: string[] = []

/** Una sesión nueva de esa cuenta: lo que tiene un navegador después de entrar. */
async function entrar(correo = correos[0] as string) {
  const cliente = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await cliente.auth.signInWithPassword({ email: correo, password: CLAVE })
  if (error || !data.session) throw new Error(`entrar: ${error?.message}`)
  const token = data.session.access_token
  const carga = JSON.parse(Buffer.from(token.split('.')[1] as string, 'base64url').toString())
  return {
    token,
    /** La fila de `auth.sessions`. */
    sesion: carga.session_id as string,
    salir: async (scope: 'local' | 'global' = 'local') => {
      const { data: actual } = await cliente.auth.getSession()
      const r = await fetch(`${LOCAL_URL}/auth/v1/logout?scope=${scope}`, {
        method: 'POST',
        headers: {
          apikey: LOCAL_ANON_KEY,
          authorization: `Bearer ${actual.session?.access_token}`,
        },
      })
      expect(r.status).toBe(204)
    },
    renovar: async () => {
      const r = await cliente.auth.refreshSession()
      expect(r.error).toBeNull()
      return r.data.session?.access_token ?? ''
    },
  }
}

const cuerpo = (endpoint: string) =>
  JSON.stringify({ endpoint, keys: { p256dh: 'p256dh-de-prueba', auth: 'auth-de-prueba' } })
const cabeceras = (token: string) => ({
  'content-type': 'application/json',
  authorization: `Bearer ${token}`,
})
const activar = (token: string, endpoint: string) =>
  POST(new Request(URL_API, { method: 'POST', headers: cabeceras(token), body: cuerpo(endpoint) }))
/** Lo que pregunta la web al abrirse. */
const mirar = (token: string, endpoint: string) =>
  ME(
    new Request(`${URL_API}/me?endpoint=${encodeURIComponent(endpoint)}`, {
      headers: cabeceras(token),
    }),
  )

/** A qué navegadores les llegaría un aviso ahora. */
async function reciben(): Promise<string[]> {
  const { data, error } = await localClient
    .from('push_subscriptions')
    .select('endpoint')
    .like('endpoint', `${PREFIJO}%`)
    .order('endpoint')
  if (error) throw new Error(error.message)
  return data.map((r) => r.endpoint)
}

/** Una suscripción de antes de la 0312: sin sesión apuntada. */
async function antigua(endpoint: string, cuenta = 0) {
  const { error } = await localClient.from('push_subscriptions').insert({
    user_id: ids[cuenta] as string,
    endpoint,
    p256dh: 'p256dh-de-prueba',
    auth: 'auth-de-prueba',
  })
  if (error) throw new Error(error.message)
}

const limpiar = () =>
  localClient.from('push_subscriptions').delete().like('endpoint', `${PREFIJO}%`)

beforeAll(async () => {
  for (const email of correos) {
    const { data, error } = await localClient.auth.admin.createUser({
      email,
      password: CLAVE,
      email_confirm: true,
      user_metadata: { full_name: 'Push Sesion' },
    })
    if (error) throw new Error(error.message)
    ids.push(data.user.id)
  }
})
beforeEach(async () => {
  await limpiar()
  // Cada prueba decide qué sesiones hay: de cuántas quedan depende qué se corta.
  const r = await psql(
    `delete from auth.sessions where user_id in (${ids.map((id) => `'${id}'`).join(',')});`,
  )
  expect(r.code, r.stderr).toBe(0)
})
afterAll(async () => {
  await limpiar()
  for (const id of ids) {
    await localClient.from('users').delete().eq('id', id)
    await localClient.auth.admin.deleteUser(id)
  }
})

/** El cuerpo se lee después de comprobar la sesión: es ahí donde se cierra. */
function cierraAlLeer(sesion: { salir: () => Promise<void> }, texto: string) {
  return new ReadableStream(
    {
      async pull(control) {
        await sesion.salir()
        control.enqueue(new TextEncoder().encode(texto))
        control.close()
      },
    },
    { highWaterMark: 0 },
  )
}

describe('la suscripción vive lo que vive su sesión', () => {
  it('salir en un navegador corta los avisos de ese y no los del otro', async () => {
    const telefono = await entrar()
    const otro = await entrar()
    expect((await activar(telefono.token, TELEFONO)).status).toBe(201)
    expect((await activar(otro.token, OTRO)).status).toBe(201)
    expect(await reciben()).toEqual([OTRO, TELEFONO])

    await telefono.salir()
    expect(await reciben()).toEqual([OTRO])
  })

  it('«cerrar en todos» corta también los del teléfono perdido', async () => {
    const perdido = await entrar()
    const mio = await entrar()
    await activar(perdido.token, TELEFONO)
    await activar(mio.token, OTRO)

    await mio.salir('global')
    expect(await reciben()).toEqual([])
  })

  it('renovar el token no corta nada', async () => {
    const telefono = await entrar()
    await activar(telefono.token, TELEFONO)
    const nuevo = await telefono.renovar()
    expect(nuevo).not.toBe(telefono.token)
    expect(await reciben()).toEqual([TELEFONO])
    expect((await activar(nuevo, TELEFONO)).status).toBe(201)
    expect(await reciben()).toEqual([TELEFONO])
  })

  it('una suscripción de antes sigue recibiendo mientras su aparato tenga la sesión abierta; al abrir la web queda atada y salir la corta', async () => {
    const telefono = await entrar()
    await antigua(TELEFONO)
    // Salir en otro aparato no se la quita.
    const otro = await entrar()
    await otro.salir()
    expect(await reciben()).toEqual([TELEFONO])

    expect((await (await mirar(telefono.token, TELEFONO)).json()).data).toEqual({
      owned: true,
      exists: true,
    })
    await telefono.salir()
    expect(await reciben()).toEqual([])
  })

  it('«cerrar en todos» con la baja fallida corta también la suscripción de antes del aparato perdido, y solo la de esa cuenta', async () => {
    await entrar() // El aparato perdido, con su sesión abierta.
    await entrar(correos[1])
    await antigua(TELEFONO)
    await antigua(OTRO, 1)
    const mio = await entrar()

    // La baja global nunca llegó al servidor: solo el cierre.
    await mio.salir('global')
    expect(await reciben()).toEqual([OTRO])

    // Volver a entrar no la revive.
    await entrar()
    expect(await reciben()).toEqual([OTRO])
  })

  it('una suscripción de antes se va con la última sesión, no con una cualquiera', async () => {
    const [una, dos] = [await entrar(), await entrar()]
    await antigua(TELEFONO)
    await una.salir()
    expect(await reciben()).toEqual([TELEFONO])
    await dos.salir()
    expect(await reciben()).toEqual([])
  })

  it('la misma cuenta volvió a entrar en ese navegador: cerrar la sesión vieja no corta la nueva', async () => {
    const vieja = await entrar()
    await activar(vieja.token, TELEFONO)
    const nueva = await entrar()
    await mirar(nueva.token, TELEFONO)

    await vieja.salir()
    expect(await reciben()).toEqual([TELEFONO])
    await nueva.salir()
    expect(await reciben()).toEqual([])
  })

  it('que otra cuenta pregunte por ese navegador no le quita los avisos a su dueño', async () => {
    const duenio = await entrar()
    await activar(duenio.token, TELEFONO)
    const ajena = await entrar(correos[1])
    expect((await (await mirar(ajena.token, TELEFONO)).json()).data).toEqual({
      owned: false,
      exists: true,
    })
    await ajena.salir()
    expect(await reciben()).toEqual([TELEFONO])
  })

  it('activar que llega con la sesión ya cerrada: 401, y no deja avisos sin dueño', async () => {
    const telefono = await entrar()
    await telefono.salir()
    expect((await activar(telefono.token, TELEFONO)).status).toBe(401)
    expect(await reciben()).toEqual([])
  })

  it('la sesión se cierra mientras se activa: 401, y no deja avisos sin dueño', async () => {
    const telefono = await entrar()
    const res = await POST(
      new Request(URL_API, {
        method: 'POST',
        headers: cabeceras(telefono.token),
        body: cierraAlLeer(telefono, cuerpo(TELEFONO)),
        duplex: 'half',
      } as RequestInit),
    )
    expect(res.status).toBe(401)
    expect(await reciben()).toEqual([])
  })
})

describe('el registro de la app vive lo que vive su sesión', () => {
  const RUTA = 'http://localhost:3001/api/v1/push/devices'
  const nuevo = () => ({ install: crypto.randomUUID(), fcm: `fcm-${crypto.randomUUID()}` })
  type Aparato = ReturnType<typeof nuevo>
  const datos = (a: Aparato) => ({
    platform: 'android',
    app: 'customer',
    token: a.fcm,
    appVersion: '1.0.0',
    notificationsEnabled: true,
  })
  const registrar = (token: string, a: Aparato, body?: ReadableStream) =>
    PUT(
      new Request(`${RUTA}/${a.install}`, {
        method: 'PUT',
        headers: cabeceras(token),
        body: body ?? JSON.stringify(datos(a)),
        duplex: 'half',
      } as RequestInit),
      { params: Promise.resolve({ installId: a.install }) },
    )
  /** Los tokens a los que `send-push` les mandaría un aviso ahora, con sus mismos filtros. */
  async function suenan(cuenta = 0): Promise<string[]> {
    const { data, error } = await localClient
      .from('push_devices')
      .select('token')
      .eq('user_id', ids[cuenta] as string)
      .eq('app', 'customer')
      .is('disabled_at', null)
      .eq('notifications_enabled', true)
      .order('created_at')
    if (error) throw new Error(error.message)
    return data.map((d) => d.token)
  }
  /** Un registro de antes de la 0312, o de la API anterior: la función con sus doce argumentos. */
  async function antiguo(a: Aparato, cuenta = 0) {
    const nulo = null as unknown as string
    const { error } = await localClient.rpc('register_push_device', {
      p_actor_user_id: ids[cuenta] as string,
      p_install_id: a.install,
      p_platform: 'android',
      p_app: 'customer',
      p_token: a.fcm,
      p_environment: 'production',
      p_app_version: '1.0.0',
      p_os_version: nulo,
      p_device_model: nulo,
      p_locale: nulo,
      p_timezone: nulo,
      p_notifications_enabled: true,
    })
    if (error) throw new Error(error.message)
  }

  beforeEach(async () => {
    await localClient.from('push_devices').delete().in('user_id', ids)
  })

  it('salir en un aparato corta los avisos de ese y no los del otro', async () => {
    const [uno, dos] = [await entrar(), await entrar()]
    const [a, b] = [nuevo(), nuevo()]
    expect((await registrar(uno.token, a)).status).toBe(200)
    expect((await registrar(dos.token, b)).status).toBe(200)
    expect(await suenan()).toEqual([a.fcm, b.fcm])
    await uno.salir()
    expect(await suenan()).toEqual([b.fcm])
  })

  it('«cerrar en todos» desde otro aparato corta los del teléfono perdido', async () => {
    const [perdido, mio] = [await entrar(), await entrar()]
    await registrar(perdido.token, nuevo())
    await mio.salir('global')
    expect(await suenan()).toEqual([])
  })

  it('«cerrar en todos» con la baja fallida corta también la app registrada antes de la 0312, y solo la de esa cuenta', async () => {
    const [perdido, ajeno] = [nuevo(), nuevo()]
    await entrar()
    await entrar(correos[1])
    await antiguo(perdido)
    await antiguo(ajeno, 1)
    const mio = await entrar()

    await mio.salir('global')
    expect(await suenan()).toEqual([])
    expect(await suenan(1)).toEqual([ajeno.fcm])

    // Entra otra vez, en un aparato nuevo: suena ese y el perdido sigue callado.
    const actual = nuevo()
    await registrar((await entrar()).token, actual)
    expect(await suenan()).toEqual([actual.fcm])
  })

  it('«cerrar en todos» a la vez que el aparato de antes se registra otra vez: en ningún orden queda sonando', async () => {
    const cerrar = `delete from auth.sessions where user_id = '${ids[0]}';`
    // Primero el registro: el cierre lo espera y se lleva lo que acaba de atar.
    const a = nuevo()
    await antiguo(a)
    const telefono = await entrar()
    const atando = await sesionRetenida(
      `push-${a.install}`,
      `update public.push_devices set session_id =
         (select id from auth.sessions where user_id = '${ids[0]}') where install_id = '${a.install}';`,
    )
    await telefono.salir('global')
    await atando.terminado
    expect(await suenan()).toEqual([])

    // Primero el cierre: el registro lo espera y se rechaza.
    const b = nuevo()
    await antiguo(b)
    const otro = await entrar()
    const cerrando = await sesionRetenida(`push-${b.install}`, cerrar)
    expect((await registrar(otro.token, b)).status).toBe(401)
    await cerrando.terminado
    expect(await suenan()).toEqual([])
  })

  it('dos cierres de un solo aparato a la vez, las dos últimas sesiones: el segundo espera al primero y no queda nada', async () => {
    const quedan = async () => [...(await reciben()), ...(await suenan())]
    // En orden conocido: otra sesión ya borró la suya y todavía no confirma.
    const [una, dos] = [await entrar(), await entrar()]
    await antiguo(nuevo())
    await antigua(TELEFONO)
    const cerrando = await sesionRetenida(
      `salir-${ids[0]}`,
      `delete from auth.sessions where id = '${una.sesion}';`,
    )
    await dos.salir()
    await cerrando.terminado
    expect(await quedan()).toEqual([])

    // Y con dos `/logout` reales en paralelo, varias veces: el cruce no sale siempre.
    for (let i = 0; i < 12; i++) {
      const [a, b] = [await entrar(), await entrar()]
      await antiguo(nuevo())
      await antigua(TELEFONO)
      await Promise.all([a.salir(), b.salir()])
      expect(await quedan(), `vuelta ${i}`).toEqual([])
    }
  }, 60_000)

  it('LÍMITE: «cerrar en todos» y el aparato que ata su registro de antes se cruzan: la base corta a uno y nada queda sonando', async () => {
    const a = nuevo()
    await antiguo(a)
    const telefono = await entrar()
    // El que ata bloquea su registro y luego la sesión; el cierre, al revés.
    const atando = await sesionRetenida(
      `cruce-${a.install}`,
      `select 1 from public.push_devices where install_id = '${a.install}' for update;
       select pg_sleep(2);
       update public.push_devices set session_id = '${telefono.sesion}' where install_id = '${a.install}';`,
    )
    const final = atando.terminado.then(
      () => 'ató',
      (e) => String(e),
    )
    await telefono.salir('global')
    expect(await final).toContain('deadlock detected')
    expect(await suenan()).toEqual([])
  })

  it('la baja `{ all: true }` quita también las apps registradas antes de la 0312, y solo las de esa cuenta', async () => {
    const quitar = (token: string, body: object) =>
      DELETE(
        new Request(URL_API, {
          method: 'DELETE',
          headers: cabeceras(token),
          body: JSON.stringify(body),
        }),
      )
    const [perdido, ajeno] = [nuevo(), nuevo()]
    await antiguo(perdido)
    await antiguo(ajeno, 1)
    const mio = await entrar()
    await activar(mio.token, TELEFONO)

    // Dar de baja un navegador no apaga las apps.
    expect((await quitar(mio.token, { endpoint: TELEFONO })).status).toBe(200)
    expect(await suenan()).toEqual([perdido.fcm])

    expect((await quitar(mio.token, { all: true })).status).toBe(200)
    expect(await suenan()).toEqual([])
    expect(await suenan(1)).toEqual([ajeno.fcm])
  })

  it('renovar la sesión, registrarse otra vez o que rote el token de FCM no corta nada ni lo desata', async () => {
    const telefono = await entrar()
    const a = nuevo()
    await registrar(telefono.token, a)
    const renovado = await telefono.renovar()
    expect(await suenan()).toEqual([a.fcm])
    expect((await registrar(renovado, a)).status).toBe(200)
    const rotado = { ...a, fcm: nuevo().fcm }
    expect((await registrar(renovado, rotado)).status).toBe(200)
    expect(await suenan()).toEqual([rotado.fcm])
    await telefono.salir()
    expect(await suenan()).toEqual([])
  })

  it('un registro de antes sigue recibiendo mientras su aparato tenga la sesión abierta; al registrarse otra vez queda atado y salir lo corta', async () => {
    const a = nuevo()
    const telefono = await entrar()
    await antiguo(a)
    await (await entrar()).salir()
    expect(await suenan()).toEqual([a.fcm])

    await registrar(telefono.token, a)
    await telefono.salir()
    expect(await suenan()).toEqual([])
  })

  it('la misma cuenta volvió a entrar en el aparato: cerrar la sesión vieja no corta la nueva', async () => {
    const a = nuevo()
    const vieja = await entrar()
    await registrar(vieja.token, a)
    const nueva = await entrar()
    await registrar(nueva.token, a)
    await vieja.salir()
    expect(await suenan()).toEqual([a.fcm])
    await nueva.salir()
    expect(await suenan()).toEqual([])
  })

  it('entró otra cuenta en el aparato: cerrar tarde la de quien salió no le quita los avisos', async () => {
    const a = nuevo()
    const quienSalio = await entrar()
    await registrar(quienSalio.token, a)
    // La app cambia de instalación al salir; el token de FCM es el mismo.
    const mismoAparato = { install: crypto.randomUUID(), fcm: a.fcm }
    const quienEntro = await entrar(correos[1])
    expect((await registrar(quienEntro.token, mismoAparato)).status).toBe(200)
    expect(await suenan(0)).toEqual([])
    await quienSalio.salir('global')
    expect(await suenan(1)).toEqual([a.fcm])
    await quienEntro.salir()
    expect(await suenan(1)).toEqual([])
  })

  it('la sesión se cierra mientras se registra: 401, y no deja avisos sin dueño', async () => {
    const telefono = await entrar()
    const a = nuevo()
    const res = await registrar(telefono.token, a, cierraAlLeer(telefono, JSON.stringify(datos(a))))
    expect(res.status).toBe(401)
    expect(await suenan()).toEqual([])
  })
})

const archivo = (ruta: string) =>
  readFileSync(new URL(`../../../../supabase/${ruta}`, import.meta.url), 'utf8')

/** Todo en una transacción que se deshace: la base compartida no cambia. */
describe('aplicar y revertir la 0312', () => {
  const NOMBRE = '0312_a_push_registration_ends_with_its_session'
  const migracion = archivo(`migrations/${NOMBRE}.sql`)
  const rollback = archivo(`rollbacks/${NOMBRE}.rollback.sql`)
  const ESTADO = `select 'filas ' || count(*) from public.push_subscriptions where endpoint = '${TELEFONO}';
    select 'columnas ' || count(*) from pg_attribute
     where attrelid in ('public.push_subscriptions'::regclass, 'public.push_devices'::regclass)
       and attname = 'session_id' and not attisdropped;
    select 'funcion ' || count(*) || ' ' || max(pronargs) || ' ' ||
           bool_and(has_function_privilege('service_role', oid, 'execute')
                    and not has_function_privilege('authenticated', oid, 'execute'))
      from pg_proc where pronamespace = 'public'::regnamespace and proname = 'register_push_device';
    select 'espera ' || current_setting('lock_timeout');`

  it('revertir no borra suscripciones, reaplicar tampoco, y repetir cualquiera no falla', async () => {
    const telefono = await entrar()
    await activar(telefono.token, TELEFONO)
    const r = await psql(
      [
        'BEGIN;',
        migracion,
        migracion,
        ESTADO,
        rollback,
        rollback,
        ESTADO,
        migracion,
        ESTADO,
        'ROLLBACK;',
      ].join('\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    const estado = r.lineas.filter((l) => /^(filas|columnas|funcion|espera) /.test(l))
    const con = (n: number, argumentos: number) => [
      'filas 1',
      `columnas ${n}`,
      `funcion 1 ${argumentos} true`,
      'espera 0',
    ]
    expect(estado).toEqual([...con(2, 13), ...con(0, 12), ...con(2, 13)])
  })
})

/** En una transacción que se deshace. Con un candado por cuenta fallaba con «out of shared memory». */
it('cerrar de una vez las sesiones de 20 000 cuentas: solo hacen fila las que tienen registros de antes', async () => {
  const n = 20_000
  const cuenta = (i: string) => `('00000315-0000-4000-8000-' || lpad(${i}::text, 12, '0'))::uuid`
  const r = await psql(
    `BEGIN;
     insert into auth.users (id, email, raw_user_meta_data)
       select ${cuenta('i')}, 'test-push-masivo-' || i || '@integration.local', '{"full_name":"Masivo"}'
         from generate_series(1, ${n}) i;
     insert into auth.sessions (id, user_id) select gen_random_uuid(), ${cuenta('i')} from generate_series(1, ${n}) i;
     insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
       select ${cuenta('i')}, '${PREFIJO}-masivo-' || i, 'x', 'x' from generate_series(1, 3) i;
     insert into auth.sessions (id, user_id) values (gen_random_uuid(), ${cuenta('3')});
     delete from auth.sessions s using (
       select distinct on (user_id) id from auth.sessions where user_id::text like '00000315-%'
     ) una where s.id = una.id;
     select 'candados ' || count(*) from pg_locks where pid = pg_backend_pid() and locktype = 'advisory';
     select 'quedan ' || coalesce(string_agg(right(endpoint, 1), ','), 'ninguna')
       from public.push_subscriptions where endpoint like '${PREFIJO}-masivo-%';
     ROLLBACK;`,
  )
  expect(r.code, r.stderr).toBe(0)
  // La tercera cuenta conserva otra sesión: su registro se queda.
  expect(r.lineas).toEqual(['candados 3', 'quedan 3'])
}, 120_000)

describe('aplicar y revertir la 0315', () => {
  const NOMBRE = '0315_a_signed_out_account_keeps_no_push'
  const migracion = archivo(`migrations/${NOMBRE}.sql`)
  const rollback = archivo(`rollbacks/${NOMBRE}.rollback.sql`)
  const FILAS = `select 'filas ' || coalesce(string_agg(right(endpoint, 5), ',' order by endpoint), 'ninguna')
      from public.push_subscriptions where endpoint like '${PREFIJO}%';`
  const TRIGGER = `select 'trigger ' || count(*) from pg_trigger
     where tgrelid = 'auth.sessions'::regclass and not tgisinternal;
    select 'espera ' || current_setting('lock_timeout');`
  const nula = (endpoint: string, cuenta: number) =>
    `insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
     values ('${ids[cuenta]}', '${endpoint}', 'x', 'x') on conflict do nothing;`

  it('al aplicarla se van los registros de cuentas sin sesión y no los de quien sigue dentro; repetir cualquiera no falla', async () => {
    await entrar()
    const r = await psql(
      [
        ...['BEGIN;', rollback, rollback, TRIGGER, nula(TELEFONO, 0), nula(OTRO, 1), FILAS],
        ...[migracion, migracion, TRIGGER, FILAS],
        // Con ella puesta, el borrado de la última sesión se lleva el que quedaba.
        `delete from auth.sessions where user_id = '${ids[0]}';`,
        ...[FILAS, 'ROLLBACK;'],
      ].join('\n'),
    )
    expect(r.code, r.stderr).toBe(0)
    expect(r.lineas.filter((l) => /^(filas|trigger|espera) /.test(l))).toEqual([
      ...['trigger 0', 'espera 0', 'filas -otro,efono'],
      ...['trigger 1', 'espera 0', 'filas efono', 'filas ninguna'],
    ])
  })
})
