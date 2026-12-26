/**
 * Cerrar la sesión corta los avisos de ese navegador en el SERVIDOR (0313, CAX-B-009), aunque fallen las dos bajas de
 * la web: el DELETE de la suscripción y `unsubscribe()` del navegador. Aquí no se llama a ninguna: solo al `/logout`.
 *
 * Todo real contra la base local: sesiones de GoTrue, rutas de la API y la fila que lee `send-push`. Sin fila no hay
 * envío. Los endpoints llevan el prefijo que barre `push-subscriptions.integration.test.ts`.
 */
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { localClient } from './helpers/local-db'
import { psql } from './helpers/psql-session'

// Llaves del stack local de la CLI: públicas y documentadas, como en `push-subscriptions.integration.test.ts`.
const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
process.env.NEXT_PUBLIC_SUPABASE_URL ??= LOCAL_URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= LOCAL_ANON_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY ??=
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'

import { GET as ME } from '../../app/api/v1/push/subscriptions/me/route'
import { POST } from '../../app/api/v1/push/subscriptions/route'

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
  return {
    token: data.session.access_token,
    salir: async (scope: 'local' | 'global' = 'local') => {
      expect((await cliente.auth.signOut({ scope })).error).toBeNull()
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

/** Una suscripción de antes de la 0313: sin sesión apuntada. */
async function antigua(endpoint: string) {
  const { error } = await localClient.from('push_subscriptions').insert({
    user_id: ids[0] as string,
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
})
afterAll(async () => {
  await limpiar()
  for (const id of ids) {
    await localClient.from('users').delete().eq('id', id)
    await localClient.auth.admin.deleteUser(id)
  }
})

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

  it('una suscripción de antes sigue recibiendo; al abrir la web queda atada y salir la corta', async () => {
    await antigua(TELEFONO)
    const otro = await entrar()
    await otro.salir()
    expect(await reciben()).toEqual([TELEFONO])

    const telefono = await entrar()
    expect((await (await mirar(telefono.token, TELEFONO)).json()).data).toEqual({
      owned: true,
      exists: true,
    })
    await telefono.salir()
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
    // El cuerpo se lee después de comprobar la sesión: es ahí donde se cierra.
    const lento = new ReadableStream(
      {
        async pull(control) {
          await telefono.salir()
          control.enqueue(new TextEncoder().encode(cuerpo(TELEFONO)))
          control.close()
        },
      },
      { highWaterMark: 0 },
    )
    const res = await POST(
      new Request(URL_API, {
        method: 'POST',
        headers: cabeceras(telefono.token),
        body: lento,
        duplex: 'half',
      } as RequestInit),
    )
    expect(res.status).toBe(401)
    expect(await reciben()).toEqual([])
  })
})

/** Todo en una transacción que se deshace: la base compartida no cambia. */
describe('aplicar y revertir la 0313', () => {
  const archivo = (ruta: string) =>
    readFileSync(new URL(`../../../../supabase/${ruta}`, import.meta.url), 'utf8')
  const NOMBRE = '0313_a_web_push_subscription_ends_with_its_session'
  const migracion = archivo(`migrations/${NOMBRE}.sql`)
  const rollback = archivo(`rollbacks/${NOMBRE}.rollback.sql`)
  const ESTADO = `select 'filas ' || count(*) from public.push_subscriptions where endpoint = '${TELEFONO}';
    select 'columna ' || count(*) from pg_attribute
     where attrelid = 'public.push_subscriptions'::regclass and attname = 'session_id' and not attisdropped;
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
    const estado = r.lineas.filter((l) => /^(filas|columna|espera) /.test(l))
    const con = (n: number) => ['filas 1', `columna ${n}`, 'espera 0']
    expect(estado).toEqual([...con(1), ...con(0), ...con(1)])
  })
})
