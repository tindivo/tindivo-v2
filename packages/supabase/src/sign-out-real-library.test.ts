import { stringFromBase64URL, stringToBase64URL } from '@supabase/ssr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

function pendiente() {
  let resolve = () => {}
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

type Almacen = Record<'setItem' | 'removeItem', (clave: string, valor?: string) => Promise<void>>

/** Lo que hay en las cookies, sin preguntárselo a ningún cliente. */
function guardada(): string | null {
  const trozos = [...tarro].filter(([k]) => k === CLAVE || k.startsWith(`${CLAVE}.`))
  if (trozos.length === 0) return null
  const texto = trozos.map(([, v]) => v).join('')
  return JSON.parse(stringFromBase64URL(texto.replace('base64-', ''))).user.id
}

/** Los avisos entre pestañas viajan por `BroadcastChannel`: se les da tiempo a llegar. */
const avisosEntregados = () => new Promise((r) => setTimeout(r, 30))

async function abrirPestana() {
  vi.resetModules()
  const { createTindivoBrowserClient } = await import('./client-helpers')
  const { closeLocalSession, signOutEverywhere, signOutLocal } = await import('./sign-out-local')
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
  /**
   * Para a auth-js en su próxima llamada para guardar o borrar la sesión: la red ya respondió, el `fetch` de la casa ya
   * comprobó y todavía no se tocó nada. Con `antes: false`, justo después de tocarla y antes de avisar.
   */
  const parar = (metodo: 'setItem' | 'removeItem', antes = true) => {
    const { storage } = client.auth as unknown as { storage: Almacen }
    const seguir = storage[metodo].bind(storage)
    const llego = pendiente()
    const suelta = pendiente()
    storage[metodo] = async (clave, valor) => {
      if (clave !== CLAVE) return seguir(clave, valor)
      storage[metodo] = seguir
      if (!antes) await seguir(clave, valor)
      llego.resolve()
      await suelta.promise
      if (antes) await seguir(clave, valor)
    }
    return { llego: llego.promise, soltar: () => suelta.resolve() }
  }
  return {
    client,
    parar,
    eventos,
    quien,
    entrar,
    salir: (cuenta: string) => closeLocalSession(client, cuenta),
    salirDeTodos: (cuenta: string | null) => signOutEverywhere(client, cuenta),
    salirDeAqui: (cuenta: string | null) => signOutLocal(client, cuenta),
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
    if (url.pathname.endsWith('/user')) {
      return Promise.resolve(Response.json({ error_code: 'session_not_found' }, { status: 403 }))
    }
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

/**
 * CAX-D-014: auth-js se calla el 401, 403 o 404 de `/logout`, borra la sesión de aquí y contesta sin error. Aquí se
 * salió; de que se cerraran los demás aparatos no hay ninguna prueba.
 */
describe('el servidor no acepta la sesión al cerrarla', () => {
  const GLOBAL = '/auth/v1/logout?global'
  const no = (status: number, error_code: string) =>
    Response.json({ error_code, msg: 'x' }, { status })
  const rechazos: Array<[number, string]> = [
    [401, 'bad_jwt'],
    [403, 'session_not_found'],
    [404, 'user_not_found'],
  ]

  it.each(
    rechazos,
  )('en todos, con %i %s: error, aunque la de aquí ya no esté', async (status, code) => {
    const a = await abrirPestana()
    await a.entrar('moto-a')
    const saliendo = a.salirDeTodos('moto-a')
    ;(await espera(GLOBAL)).responder(no(status, code))
    expect((await saliendo).error).toMatchObject({ code: 'global_sign_out_unconfirmed' })
    expect(guardada()).toBeNull()
  })

  it.each(rechazos)('solo aquí, con %i %s: cuenta como salida', async (status, code) => {
    const a = await abrirPestana()
    await a.entrar('moto-a')
    const saliendo = a.salir('moto-a')
    ;(await espera(LOGOUT)).responder(no(status, code))
    expect(await saliendo).toBe('ok')
    expect(guardada()).toBeNull()
  })

  it('en todos, y ya no hay sesión con la que pedirlo: error', async () => {
    const a = await abrirPestana()
    await a.entrar('moto-a')
    tarro.clear()
    expect((await a.salirDeTodos('moto-a')).error).toMatchObject({
      code: 'global_sign_out_unconfirmed',
    })
    expect(retenidas).toHaveLength(0)
  })

  it('en todos, y el servidor los cerró: sin error; ese sí no vale para el siguiente cierre', async () => {
    const a = await abrirPestana()
    await a.entrar('moto-a')
    const primero = a.salirDeTodos('moto-a')
    ;(await espera(GLOBAL)).responder(vacia())
    expect((await primero).error).toBeNull()

    retenidas = []
    await a.entrar('moto-a')
    const segundo = a.salirDeTodos('moto-a')
    ;(await espera(GLOBAL)).responder(no(403, 'session_not_found'))
    expect((await segundo).error).not.toBeNull()
  })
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

/**
 * CAX-B-007: la comprobación del `fetch` ya pasó, con la sesión de A todavía guardada, y B entra en otra pestaña antes
 * de que auth-js guarde o borre. Con Web Locks y sin ellos.
 */
describe.each([
  ['con Web Locks', true],
  ['sin Web Locks', false],
])('B entra entre la última comprobación y la escritura, %s', (_c, conCandado) => {
  beforeEach(() => {
    if (conCandado) expect(navigator.locks).toBeDefined()
    else vi.stubGlobal('navigator', {})
  })

  /** A dentro con el token vencido: lo próximo que haga es renovarlo. La pestaña `b` ya estaba abierta. */
  async function pestanaConTokenVencido() {
    const a = await abrirPestana()
    await a.quien()
    const b = await abrirPestana()
    await b.quien()
    // Al abrirse, cada pestaña mira una vez si toca renovar: que lo haga antes, con nadie dentro.
    await avisosEntregados()
    const vencida = sesionDe('cajera-a', -60)
    tarro.set(CLAVE, `base64-${b64(vencida)}`)
    /** La misma sesión, renovada. */
    const renovada = () => {
      const nueva = sesionDe('cajera-a')
      const [cabecera, , firma] = nueva.access_token.split('.')
      const id = JSON.parse(
        stringFromBase64URL(vencida.access_token.split('.')[1] ?? ''),
      ).session_id
      const datos = b64({ sub: 'cajera-a', session_id: id, exp: nueva.expires_at })
      return { ...nueva, access_token: `${cabecera}.${datos}.${firma}` }
    }
    return { a, b, renovada }
  }

  type Pestana = Awaited<ReturnType<typeof abrirPestana>>
  async function bSigueDentro(...pestanas: Pestana[]) {
    await avisosEntregados()
    expect(guardada()).toBe('cajera-b')
    for (const p of pestanas) {
      expect(p.eventos.at(-1)).toBe('cajera-b')
      expect(await p.quien()).toBe('cajera-b')
    }
  }

  it.each([
    'otra pestaña',
    'la misma pestaña',
  ])('cierre de sesión de A, B entra en %s', async (donde) => {
    const a = await abrirPestana()
    await a.entrar('cajera-a')
    const pausa = a.parar('removeItem')
    const saliendo = a.salir('cajera-a')
    ;(await espera(LOGOUT)).responder(vacia())
    await pausa.llego
    const b = donde === 'otra pestaña' ? await abrirPestana() : a
    await b.entrar('cajera-b')
    await avisosEntregados()
    const desde = b.eventos.length
    pausa.soltar()
    expect(await saliendo).toBe('stale')
    await bSigueDentro(a, b)
    // A la pestaña de B no le llega nada de A, ni siquiera de paso.
    expect(b.eventos.slice(desde).filter((e) => e !== 'cajera-b')).toEqual([])
  })

  it('cerrar en todos los dispositivos', async () => {
    const a = await abrirPestana()
    await a.entrar('cajera-a')
    const pausa = a.parar('removeItem')
    const saliendo = a.salirDeTodos('cajera-a')
    ;(await espera('/auth/v1/logout?global')).responder(vacia())
    await pausa.llego
    const b = await abrirPestana()
    await b.entrar('cajera-b')
    pausa.soltar()
    expect((await saliendo).error).not.toBeNull()
    await bSigueDentro(a, b)
  })

  it('renovación de A que sale bien', async () => {
    const { a, b, renovada } = await pestanaConTokenVencido()
    const pausa = a.parar('setItem')
    const mirando = a.quien()
    ;(await espera('refresh_token')).responder(Response.json(renovada()))
    await pausa.llego
    await b.entrar('cajera-b')
    await avisosEntregados()
    const desde = b.eventos.length
    pausa.soltar()
    // Quien preguntaba recibe la sesión que hay, no la de A.
    expect(await mirando).toBe('cajera-b')
    await bSigueDentro(a, b)
    expect(b.eventos.slice(desde).filter((e) => e !== 'cajera-b')).toEqual([])
  })

  it.each([400, 500])('renovación de A rechazada con %s', async (status) => {
    const { a, b } = await pestanaConTokenVencido()
    const pausa = a.parar('removeItem')
    const mirando = a.quien()
    ;(await espera('refresh_token')).responder(Response.json({ msg: 'no' }, { status }))
    await pausa.llego
    await b.entrar('cajera-b')
    await avisosEntregados()
    const desde = b.eventos.length
    pausa.soltar()
    expect(await mirando).toBe('cajera-b')
    await bSigueDentro(a, b)
    expect(b.eventos.slice(desde).filter((e) => e !== 'cajera-b')).toEqual([])
  })

  it('A se suscribe mientras renueva: su primer aviso es B, no «sin sesión»', async () => {
    const { a, b, renovada } = await pestanaConTokenVencido()
    const pausa = a.parar('setItem')
    const primeros: Array<string | null> = []
    a.client.auth.onAuthStateChange((_e, s) => {
      primeros.push(s?.user.id ?? null)
    })
    ;(await espera('refresh_token')).responder(Response.json(renovada()))
    await pausa.llego
    await b.entrar('cajera-b')
    pausa.soltar()
    await avisosEntregados()
    expect(primeros.at(-1)).toBe('cajera-b')
    expect(primeros).not.toContain(null)
  })

  it('renovación de A que ya se guardó y todavía no avisó', async () => {
    const { a, b, renovada } = await pestanaConTokenVencido()
    const pausa = a.parar('setItem', false)
    const mirando = a.quien()
    ;(await espera('refresh_token')).responder(Response.json(renovada()))
    await pausa.llego
    expect(guardada()).toBe('cajera-a')
    await b.entrar('cajera-b')
    pausa.soltar()
    await mirando
    await bSigueDentro(a, b)
  })

  it('A cerró en otra pestaña: su renovación no la revive', async () => {
    const { a, renovada } = await pestanaConTokenVencido()
    const pausa = a.parar('setItem')
    const saliendo = a.salir('cajera-a')
    ;(await espera('refresh_token')).responder(Response.json(renovada()))
    await pausa.llego
    tarro.clear()
    pausa.soltar()
    expect(await saliendo).toBe('ok')
    expect(tarro.size).toBe(0)
    expect(a.eventos.at(-1)).toBeNull()
  })

  it('una renovación más vieja no pisa la que ya guardó otra pestaña', async () => {
    const { a, renovada } = await pestanaConTokenVencido()
    const pausa = a.parar('setItem')
    const mirando = a.quien()
    ;(await espera('refresh_token')).responder(Response.json(renovada()))
    await pausa.llego
    const ultima = renovada()
    const cookie = `base64-${b64({ ...ultima, expires_at: ultima.expires_at + 3600 })}`
    const avisos: Array<string | undefined> = []
    a.client.auth.onAuthStateChange((_e, s) => {
      avisos.push(s?.refresh_token)
    })
    tarro.set(CLAVE, cookie)
    pausa.soltar()
    expect(await mirando).toBe('cajera-a')
    await avisosEntregados()
    expect(tarro.get(CLAVE)).toBe(cookie)
    // También se avisa y se devuelve la guardada, no la vieja (M3).
    expect(avisos.length).toBeGreaterThan(0)
    expect(new Set(avisos)).toEqual(new Set([ultima.refresh_token]))
  })

  it('quien pidió una renovación más vieja recibe la guardada', async () => {
    const { a, renovada } = await pestanaConTokenVencido()
    const pausa = a.parar('setItem')
    const mirando = a.client.auth.getSession()
    ;(await espera('refresh_token')).responder(Response.json(renovada()))
    await pausa.llego
    const ultima = { ...renovada(), expires_at: Math.floor(Date.now() / 1000) + 7200 }
    tarro.set(CLAVE, `base64-${b64(ultima)}`)
    pausa.soltar()
    expect((await mirando).data.session?.refresh_token).toBe(ultima.refresh_token)
  })

  it.each([
    ['este dispositivo', 'local'],
    ['todos los dispositivos', 'global'],
  ] as const)('sin decir la cuenta: A sale de %s con el token vencido y B entra al renovar', async (_d, scope) => {
    const { a, b, renovada } = await pestanaConTokenVencido()
    const saliendo = scope === 'local' ? a.salirDeAqui(null) : a.salirDeTodos(null)
    const refresco = await espera('refresh_token')
    await b.entrar('cajera-b')
    refresco.responder(Response.json(renovada()))
    const primero = await Promise.race([saliendo, espera(`/auth/v1/logout?${scope}`)])
    // Ni se pidió revocar la sesión de B.
    expect(retenidas.filter((r) => r.ruta.includes('logout'))).toHaveLength(0)
    expect(primero).toMatchObject({ error: { status: 409 } })
    await bSigueDentro(a, b)
  })
})

it('sin nadie más, una renovación se guarda, avisa y deja cerrar sesión después', async () => {
  const a = await abrirPestana()
  await a.quien()
  tarro.set(CLAVE, `base64-${b64(sesionDe('cajera-a', -60))}`)
  const [cabecera = '', datos = '', firma = ''] = JSON.parse(
    stringFromBase64URL((tarro.get(CLAVE) ?? '').slice(7)),
  ).access_token.split('.')
  const saliendo = a.salir('cajera-a')
  const nueva = { ...sesionDe('cajera-a'), access_token: `${cabecera}.${datos}.${firma}` }
  ;(await espera('refresh_token')).responder(Response.json(nueva))
  const logout = await espera(LOGOUT)
  expect(a.eventos.at(-1)).toBe('cajera-a')
  expect((tarro.get(CLAVE) ?? '').slice(7)).toContain(b64(nueva).slice(0, 40))
  logout.responder(vacia())
  expect(await saliendo).toBe('ok')
  expect(tarro.size).toBe(0)
})

it('si cerraron su sesión desde otro aparato, preguntar quién es la borra; si ya es de B, no', async () => {
  const a = await abrirPestana()
  await a.entrar('cajera-a')
  expect((await a.client.auth.getUser()).data.user).toBeNull()
  expect(guardada()).toBeNull()

  await a.entrar('cajera-a')
  const pausa = a.parar('removeItem')
  const mirando = a.client.auth.getUser()
  await pausa.llego
  const b = await abrirPestana()
  await b.entrar('cajera-b')
  pausa.soltar()
  await mirando
  await avisosEntregados()
  expect(guardada()).toBe('cajera-b')
  expect(a.eventos.at(-1)).toBe('cajera-b')
  expect(b.eventos.at(-1)).toBe('cajera-b')
})

it('dos fábricas sobre el mismo cliente no se bloquean', async () => {
  const a = await abrirPestana()
  const { createSessionGuard } = await import('./session-guard')
  createSessionGuard(CLAVE, () => undefined).protect(a.client)
  await a.entrar('cajera-a')
  expect(guardada()).toBe('cajera-a')
})

it('sin decir la cuenta y sin nadie más, la salida cierra', async () => {
  const a = await abrirPestana()
  await a.entrar('cajera-a')
  const saliendo = a.salirDeAqui(null)
  ;(await espera(LOGOUT)).responder(vacia())
  expect((await saliendo).error).toBeNull()
  expect(tarro.size).toBe(0)
})

/** Una pestaña congelada en segundo plano (un móvil) puede quedarse con el turno de escribir. */
describe('turno de escritura retenido', { timeout: 15_000 }, () => {
  const TURNO = `tindivo:${CLAVE}:write`

  it('ni entrar ni salir escriben mientras otra pestaña tiene el turno', async () => {
    const a = await abrirPestana()
    await a.quien()
    const tomar = () => {
      const suelta = pendiente()
      navigator.locks.request(TURNO, () => suelta.promise).catch(() => {})
      return suelta.resolve
    }
    let soltar = tomar()
    const entrando = a.entrar('cajera-a')
    await avisosEntregados()
    expect(guardada()).toBeNull()
    soltar()
    await entrando
    expect(guardada()).toBe('cajera-a')

    soltar = tomar()
    const saliendo = a.salir('cajera-a')
    ;(await espera(LOGOUT)).responder(vacia())
    await avisosEntregados()
    expect(guardada()).toBe('cajera-a')
    soltar()
    expect(await saliendo).toBe('ok')
    expect(guardada()).toBeNull()
  })

  it('una pestaña que no lo suelta no impide entrar', async () => {
    const a = await abrirPestana()
    await a.quien()
    const suelta = pendiente()
    navigator.locks.request(TURNO, () => suelta.promise).catch(() => {})
    await a.entrar('cajera-a')
    expect(guardada()).toBe('cajera-a')
    // Solo se espera una vez: el turno queda libre aunque la congelada siga ahí.
    const antes = Date.now()
    await a.entrar('cajera-b')
    expect(Date.now() - antes).toBeLessThan(1000)
    expect(guardada()).toBe('cajera-b')
    suelta.resolve()
  })

  /** El navegador le da el turno a la pestaña, pero esta queda congelada antes de usarlo. */
  function congelarElProximoTurno() {
    const real = navigator.locks
    const congelada = pendiente()
    const despierta = pendiente()
    let toca = true
    const request = (
      nombre: string,
      opciones: LockOptions,
      tarea?: LockGrantedCallback<unknown>,
    ) => {
      if (nombre !== TURNO || !toca || !tarea) return real.request(nombre, opciones, tarea as never)
      toca = false
      return real
        .request(nombre, opciones, async (lock) => {
          congelada.resolve()
          await despierta.promise
          return tarea(lock)
          // Congelada tampoco se entera de que se lo quitaron.
        })
        .finally(() => despierta.promise)
    }
    vi.stubGlobal('navigator', { locks: { request } })
    return { congelada: congelada.promise, despertar: () => despierta.resolve() }
  }

  it('A pierde el turno congelada al borrar: al despertar no borra a B', async () => {
    const a = await abrirPestana()
    await a.entrar('cajera-a')
    const b = await abrirPestana()
    await b.quien()
    const hielo = congelarElProximoTurno()
    const saliendo = a.salir('cajera-a')
    ;(await espera(LOGOUT)).responder(vacia())
    await hielo.congelada
    await b.entrar('cajera-b')
    hielo.despertar()
    expect(await saliendo).toBe('stale')
    await avisosEntregados()
    expect(guardada()).toBe('cajera-b')
    expect(a.eventos.at(-1)).toBe('cajera-b')
    expect(b.eventos.at(-1)).toBe('cajera-b')
  })

  it('un ingreso que pierde el turno congelado no pisa, al despertar, a quien entró después', async () => {
    const a = await abrirPestana()
    await a.quien()
    const b = await abrirPestana()
    await b.quien()
    const hielo = congelarElProximoTurno()
    const entrando = a.client.auth.signInWithPassword({ email: 'cajera-a', password: 'x' })
    await hielo.congelada
    await b.entrar('cajera-b')
    await new Promise((r) => setTimeout(r, 1500))
    hielo.despertar()
    expect((await entrando).error?.status).toBe(409)
    await avisosEntregados()
    expect(guardada()).toBe('cajera-b')
    expect(a.eventos.at(-1)).toBe('cajera-b')
    expect(b.eventos.at(-1)).toBe('cajera-b')
  })
})

it('un token sin session_id no impide volver a entrar a la misma cuenta', async () => {
  const red = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    if (!input.includes('password')) return red(input, init)
    const s = sesionDe('cajera-a')
    const [cabecera, , firma] = s.access_token.split('.')
    const datos = b64({ sub: 'cajera-a', exp: s.expires_at })
    return Response.json({ ...s, access_token: `${cabecera}.${datos}.${firma}` })
  })
  const a = await abrirPestana()
  await a.entrar('cajera-a')
  const saliendo = a.salir('cajera-a')
  ;(await espera(LOGOUT)).responder(vacia())
  expect(await saliendo).toBe('ok')
  await a.entrar('cajera-a')
  expect(guardada()).toBe('cajera-a')
})

it('las cookies de otra pestaña a medio escribir no son «sin sesión»', async () => {
  const a = await abrirPestana()
  await a.entrar('cajera-b')
  const { data } = await a.client.auth.getSession()
  const { _notifyAllSubscribers } = a.client.auth as unknown as {
    _notifyAllSubscribers(e: string, s: unknown, difundir: boolean): Promise<void>
  }
  const trozo = tarro.get(`${CLAVE}.1`) ?? ''
  tarro.delete(`${CLAVE}.1`)
  a.eventos.length = 0
  await _notifyAllSubscribers('SIGNED_IN', data.session, false)
  await _notifyAllSubscribers('SIGNED_OUT', null, false)
  expect(a.eventos).toEqual(['cajera-b'])
  tarro.set(`${CLAVE}.1`, trozo)
})

it('una renovación que falló con 503 se puede hacer después, y no borra la sesión', async () => {
  const a = await abrirPestana()
  await a.quien()
  const vencida = sesionDe('cajera-a', -60)
  tarro.set(CLAVE, `base64-${b64(vencida)}`)
  const mirando = a.quien()
  const primera = await espera('refresh_token')
  retenidas = []
  primera.responder(Response.json({ msg: 'no' }, { status: 503 }))
  const segunda = await espera('refresh_token')
  expect(guardada()).toBe('cajera-a')
  const nueva = sesionDe('cajera-a')
  segunda.responder(Response.json({ ...nueva, access_token: vencida.access_token }))
  expect(await mirando).toBe('cajera-a')
  expect(stringFromBase64URL((tarro.get(CLAVE) ?? '').slice(7))).toContain(
    `"${nueva.refresh_token}"`,
  )
})

it('si una versión nueva de auth-js cambia por dentro, el cliente se crea igual y lo registra', async () => {
  const registro = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { createSessionGuard } = await import('./session-guard')
  const guard = createSessionGuard(CLAVE, () => undefined)
  expect(() => guard.protect({ auth: {} })).not.toThrow()
  expect(() => guard.protect({ auth: { storage: {} } })).not.toThrow()
  expect(registro).toHaveBeenCalledTimes(2)
  // Con la versión instalada no falta nada.
  registro.mockClear()
  const a = await abrirPestana()
  await a.quien()
  expect(registro).not.toHaveBeenCalled()
})
