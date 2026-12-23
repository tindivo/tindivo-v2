import { stringToBase64URL } from '@supabase/ssr'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/**
 * CAX-D-008: la salida de A no puede borrar la sesión de B, con `@supabase/auth-js` DE VERDAD.
 *
 * `signOut` lee la sesión, espera la respuesta de `/logout` y entonces borra lo que haya guardado, sea de quien sea;
 * `signInWithPassword` no toma el candado de la librería, así que B puede entrar durante esa espera. Aquí solo se
 * simulan la red y las cookies, que comparten las pestañas. Cada pestaña tiene su propio cliente, como en el navegador:
 * `@supabase/ssr` guarda uno por página y aquí todas viven en el mismo proceso, así que se le pide que no lo comparta.
 * Los clientes los sigue construyendo la fábrica de la casa, con su `storageKey`.
 */
vi.mock('@supabase/ssr', async (importOriginal) => {
  const real = await importOriginal<typeof import('@supabase/ssr')>()
  const build = real.createBrowserClient
  return {
    ...real,
    createBrowserClient: (url: string, key: string, options: object) =>
      build(url, key, { ...options, isSingleton: false }),
  }
})

const CLAVE = 'tindivo-negocios-auth'
const LOGOUT = '/auth/v1/logout?local'
let tarro = new Map<string, string>()
let pestanas: Array<{ auth: { stopAutoRefresh(): Promise<void> } }> = []
/** Lo que el servidor de auth tiene retenido, por ruta. */
let retenidas: Array<{ ruta: string; responder: (r: Response) => void }> = []
let sesiones = 0

const b64 = (o: unknown) => stringToBase64URL(JSON.stringify(o))

function sesionDe(userId: string, segundos = 3600) {
  sesiones++
  const exp = Math.floor(Date.now() / 1000) + segundos
  const payload = { sub: userId, session_id: `s${sesiones}`, exp }
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.${b64('firma')}`,
    refresh_token: `r${sesiones}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    user: {
      id: userId,
      aud: 'authenticated',
      app_metadata: {},
      // La sesión de las cuentas B no cabe en una cookie: se guarda en trozos, como las reales.
      user_metadata: userId.endsWith('-b') ? { nombre: 'ñ'.repeat(3000) } : {},
      created_at: '',
    },
  }
}

async function abrirPestana() {
  vi.resetModules()
  const { createTindivoBrowserClient } = await import('./client-helpers')
  const { closeLocalSession, signOutEverywhere } = await import('./sign-out-local')
  const client = createTindivoBrowserClient({
    url: 'http://auth.test',
    anonKey: 'anon',
    storageKey: CLAVE,
  })
  expect(pestanas).not.toContain(client)
  pestanas.push(client)
  const eventos: Array<string | null> = []
  client.auth.onAuthStateChange((_e, s) => {
    eventos.push(s?.user.id ?? null)
  })
  const quien = async () => (await client.auth.getSession()).data.session?.user.id ?? null
  const entrar = async (email: string) => {
    const { error } = await client.auth.signInWithPassword({ email, password: 'x' })
    expect(error).toBeNull()
  }
  return {
    eventos,
    quien,
    entrar,
    salir: (cuenta: string) => closeLocalSession(client, cuenta),
    salirDeTodos: (cuenta: string) => signOutEverywhere(client, cuenta),
  }
}

const espera = (ruta: string) =>
  vi.waitFor(() => {
    const r = retenidas.find((x) => x.ruta === ruta)
    if (!r) throw new Error(`nadie pidió ${ruta}`)
    return r
  })
const vacia = () => new Response(null, { status: 204 })

beforeEach(() => {
  tarro = new Map()
  pestanas = []
  retenidas = []
  // auth-js avisa de que hay varios clientes con la misma clave: aquí es a propósito.
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const documento = {
    visibilityState: 'visible',
    get cookie() {
      return [...tarro].map(([k, v]) => `${k}=${v}`).join('; ')
    },
    set cookie(linea: string) {
      const [par = '', ...attrs] = linea.split(';')
      const i = par.indexOf('=')
      if (attrs.some((a) => /^\s*max-age=0$/i.test(a))) tarro.delete(par.slice(0, i))
      else tarro.set(par.slice(0, i), par.slice(i + 1))
    },
  }
  vi.stubGlobal('document', documento)
  vi.stubGlobal('window', {
    document: documento,
    location: { href: 'http://localhost/' },
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  vi.stubGlobal('fetch', (input: string, init: RequestInit) => {
    const url = new URL(input)
    const grant = url.searchParams.get('grant_type')
    if (grant === 'password') {
      const { email } = JSON.parse(String(init.body)) as { email: string }
      return Promise.resolve(Response.json(sesionDe(email)))
    }
    return new Promise<Response>((responder) => {
      retenidas.push({
        ruta: grant ?? `${url.pathname}?${url.searchParams.get('scope')}`,
        responder,
      })
    })
  })
})

afterEach(async () => {
  for (const r of retenidas) r.responder(vacia())
  await Promise.all(pestanas.map((p) => p.auth.stopAutoRefresh()))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('sin nadie más, la salida borra la sesión y avisa', async () => {
  const a = await abrirPestana()
  await a.entrar('cajera-a')
  const saliendo = a.salir('cajera-a')
  ;(await espera(LOGOUT)).responder(vacia())
  expect(await saliendo).toBe('ok')
  expect(await a.quien()).toBeNull()
  expect(a.eventos.at(-1)).toBeNull()
})

it('B entra en la misma pestaña con el logout de A retenido: B sigue dentro', async () => {
  const a = await abrirPestana()
  await a.entrar('cajera-a')
  const saliendo = a.salir('cajera-a')
  const logout = await espera(LOGOUT)
  await a.entrar('cajera-b')
  expect(tarro.has(`${CLAVE}.1`)).toBe(true)
  logout.responder(vacia())
  const cierre = await saliendo
  expect(await a.quien()).toBe('cajera-b')
  expect(a.eventos.at(-1)).toBe('cajera-b')
  expect(cierre).toBe('stale')
})

it('B entra en OTRA pestaña con el logout de A retenido: B sigue dentro en las dos', async () => {
  const a = await abrirPestana()
  await a.entrar('cajera-a')
  const saliendo = a.salir('cajera-a')
  const logout = await espera(LOGOUT)
  const b = await abrirPestana()
  await b.entrar('cajera-b')
  logout.responder(vacia())
  const cierre = await saliendo
  expect(await b.quien()).toBe('cajera-b')
  expect(await a.quien()).toBe('cajera-b')
  // Ninguna pestaña recibe un «sin sesión» después de entrar B.
  await new Promise((r) => setTimeout(r, 20))
  expect(b.eventos.at(-1)).toBe('cajera-b')
  expect(a.eventos.at(-1)).toBe('cajera-b')
  expect(cierre).toBe('stale')
})

it('si B ya entró cuando a la salida de A le toca el turno, no se revoca la sesión de B', async () => {
  const a = await abrirPestana()
  await a.entrar('cajera-b')
  const saliendo = a.salir('cajera-a')
  const primero = await Promise.race([saliendo, espera(LOGOUT)])
  expect(primero).toBe('stale')
  expect(retenidas).toHaveLength(0)
  expect(await a.quien()).toBe('cajera-b')
})

it('la misma cuenta que vuelve a entrar en otra pestaña tampoco pierde su sesión nueva', async () => {
  const a = await abrirPestana()
  await a.entrar('cajera-a')
  const saliendo = a.salir('cajera-a')
  const logout = await espera(LOGOUT)
  const otra = await abrirPestana()
  await otra.entrar('cajera-a')
  logout.responder(vacia())
  const cierre = await saliendo
  expect(await otra.quien()).toBe('cajera-a')
  expect(cierre).toBe('error')
})

it('cerrar en todos los dispositivos tampoco borra la sesión de quien entró', async () => {
  const a = await abrirPestana()
  await a.entrar('moto-a')
  const saliendo = a.salirDeTodos('moto-a')
  const logout = await espera('/auth/v1/logout?global')
  await a.entrar('moto-b')
  logout.responder(vacia())
  const { error } = await saliendo
  expect(await a.quien()).toBe('moto-b')
  expect(error).not.toBeNull()
})

it.each([
  ['lo renueva', () => Response.json(sesionDe('cajera-a'))],
  [
    'lo rechaza',
    () => Response.json({ code: 'refresh_token_not_found', msg: 'no' }, { status: 400 }),
  ],
  // Los 5xx que auth-js 2.106.2 NO reintenta (solo 502-504, 520-524 y 530): borra la sesión guardada.
  ['falla con 500', () => Response.json({ msg: 'no' }, { status: 500 })],
  ['falla con 501', () => Response.json({ msg: 'no' }, { status: 501 })],
  ['falla con 525', () => Response.json({ msg: 'no' }, { status: 525 })],
  // Uno que sí reintenta: tampoco hace falta esperar, la sesión de A ya no está.
  ['falla con 503', () => Response.json({ msg: 'no' }, { status: 503 })],
])('A sale con el token vencido y el servidor %s cuando B ya entró: B sigue dentro', async (_c, resp) => {
  const a = await abrirPestana()
  await a.quien()
  tarro.set(CLAVE, `base64-${b64(sesionDe('cajera-a', -60))}`)
  const saliendo = a.salir('cajera-a')
  const refresco = await espera('refresh_token')
  await a.entrar('cajera-b')
  refresco.responder(resp())
  const primero = await Promise.race([saliendo, espera(LOGOUT)])
  expect(await a.quien()).toBe('cajera-b')
  expect(primero).toBe('stale')
  expect(retenidas.filter((r) => r.ruta === LOGOUT)).toHaveLength(0)
})

it.each([
  ['a la primera', false],
  ['en el reintento de un 503', true],
])('A cierra sesión en otra pestaña con un refresco en vuelo que sale bien %s: A no revive', async (_c, reintenta) => {
  const a = await abrirPestana()
  await a.quien()
  tarro.set(CLAVE, `base64-${b64(sesionDe('cajera-a', -60))}`)
  const mirando = a.quien()
  let refresco = await espera('refresh_token')
  if (reintenta) {
    retenidas = []
    refresco.responder(Response.json({ msg: 'no' }, { status: 503 }))
    refresco = await espera('refresh_token')
  }
  // Lo que deja la otra pestaña al salir: ninguna sesión guardada.
  tarro.clear()
  refresco.responder(Response.json(sesionDe('cajera-a')))
  expect(await mirando).toBeNull()
  expect(tarro.size).toBe(0)
  expect(a.eventos.at(-1)).toBeNull()

  // Y entrar de nuevo funciona: el ingreso no pasa por ese camino.
  await a.entrar('cajera-b')
  expect(await a.quien()).toBe('cajera-b')
})
