import { stringFromBase64URL, stringToBase64URL } from '@supabase/ssr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Una salida de A no puede cerrar, revocar ni quitarle los avisos a B, que entró en otra pestaña mientras tanto
 * (CAX-B-007). Con las funciones reales de esta web y `@supabase/auth-js` de verdad: aquí solo se simulan la red, las
 * cookies y el service worker. La otra pestaña es, para esta, lo que cambia en las cookies.
 */

/** `@supabase/ssr` guarda un cliente por página y `resetModules` no lo suelta: sin esto, cada prueba usaría el de la primera. */
vi.mock('@supabase/ssr', async (importOriginal) => {
  const real = await importOriginal<typeof import('@supabase/ssr')>()
  const build = real.createBrowserClient as (url: string, key: string, options: object) => unknown
  return {
    ...real,
    createBrowserClient: (url: string, key: string, options: object) =>
      build(url, key, { ...options, isSingleton: false }),
  }
})
/** React de mentira: `useEffect` corre al llamar y `useRef` guarda. Basta para usar el hook sin montar la pantalla. */
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (f: () => void) => f(),
  useRef: (current: unknown) => ({ current }),
}))
const hoja = { open: false, openSheet: vi.fn(), closeSheet: vi.fn() }
const pendienteDeGoogle = vi.hoisted(() => ({ valor: null as unknown }))
vi.mock('@/lib/onboarding-store', () => ({
  useOnboarding: Object.assign((f: (s: typeof hoja) => unknown) => f(hoja), {
    getState: () => hoja,
  }),
  readOnboardingResume: () => pendienteDeGoogle.valor,
  clearOnboardingResume: vi.fn(),
}))
vi.mock('@/components/auth-onboarding/auth-onboarding-sheet', () => ({
  AuthOnboardingSheet: () => null,
}))
vi.mock('@/components/auth-onboarding/persistence', () => ({ getProfileStatus: vi.fn() }))

const CLAVE = 'tindivo-customer-auth'
let tarro = new Map<string, string>()
let sesiones = 0
/** Lo que llegó al servidor, con la cuenta que lo firmaba. */
let llegaron: string[] = []
/** Respuestas que la prueba retiene, por ruta. */
let retener: Record<string, Promise<Response>> = {}
const bajaLocal = vi.fn(async () => true)

const b64 = (o: unknown) => stringToBase64URL(JSON.stringify(o))

function sesionDe(id: string, segundos = 3600, sesion = `s${++sesiones}`) {
  const exp = Math.floor(Date.now() / 1000) + segundos
  const datos = { sub: id, session_id: sesion, exp }
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(datos)}.${b64('firma')}`,
    refresh_token: `r${++sesiones}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    user: { id, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
  }
}
/** Entra esa cuenta desde otra pestaña. */
const entra = (id: string, segundos?: number, sesion?: string) =>
  tarro.set(CLAVE, `base64-${b64(sesionDe(id, segundos, sesion))}`)
const guardada = () => {
  const texto = tarro.get(CLAVE)
  return texto ? JSON.parse(stringFromBase64URL(texto.slice(7))).user.id : null
}

function pausa<T>() {
  let soltar: (v: T) => void = () => {}
  const espera = new Promise<T>((r) => {
    soltar = r
  })
  return { espera, soltar }
}
const llega = (texto: string) =>
  vi.waitFor(() => {
    if (!llegaron.some((l) => l.includes(texto))) throw new Error(`no llegó ${texto}: ${llegaron}`)
  })
const nadaDeB = () => expect(llegaron.filter((l) => l.startsWith('cliente-b'))).toEqual([])

let registro = pausa<unknown>()

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://auth.test')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon')
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api.test')
  tarro = new Map()
  llegaron = []
  retener = {}
  pendienteDeGoogle.valor = null
  hoja.openSheet.mockClear()
  bajaLocal.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const documento = {
    visibilityState: 'hidden',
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
    dispatchEvent: () => true,
    PushManager: class {},
    Notification: class {},
  })
  registro = pausa()
  vi.stubGlobal('navigator', {
    locks: navigator.locks,
    serviceWorker: { ready: registro.espera },
  })
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const token = (new Headers(init.headers).get('authorization') ?? '').split('.')[1]
    const quien = token ? JSON.parse(stringFromBase64URL(token)).sub : 'nadie'
    const ruta = `${url.pathname}${url.search}`
    llegaron.push(
      `${quien} ${init.method} ${ruta}${url.host === 'api.test' ? ` ${init.body}` : ''}`,
    )
    const retenida = Object.keys(retener).find((r) => ruta.includes(r))
    if (retenida) return retener[retenida]
    if (ruta.endsWith('/user')) return Response.json(sesionDe(quien).user)
    return new Response(null, { status: 204 })
  })
})

afterEach(async () => {
  // Que auth-js termine de avisar a quien se suscribió antes de quitarle las cookies.
  const { getSupabaseBrowser } = await import('../supabase/client')
  await getSupabaseBrowser().auth.getSession()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const conAvisos = () =>
  registro.soltar({
    pushManager: {
      getSubscription: async () => ({ endpoint: 'https://push/aparato', unsubscribe: bajaLocal }),
    },
  })
async function pedidosEnMemoria() {
  const { useActiveOrdersStore } = await import('../active-orders')
  useActiveOrdersStore.setState({ orders: [{ shortId: 'SUYO' }] as never, loaded: true })
  return () => useActiveOrdersStore.getState().orders.length
}

describe.each([
  ['cerrar sesión', 'signOutDevice', 'local'],
  ['cerrar en todos los dispositivos', 'signOutEverywhereDevice', 'global'],
] as const)('%s', (_n, salida, scope) => {
  it('sin nadie más: da de baja los avisos, cierra y suelta los pedidos', async () => {
    entra('cliente-a')
    conAvisos()
    const pedidos = await pedidosEnMemoria()
    const salidas = await import('../sign-out')
    const cerro = await salidas[salida]()
    const cuerpo = scope === 'local' ? { endpoint: 'https://push/aparato' } : { all: true }
    expect(llegaron).toEqual([
      // Antes de cerrar todas se pregunta si el servidor aún acepta esta sesión.
      ...(scope === 'global' ? ['cliente-a GET /auth/v1/user'] : []),
      `cliente-a DELETE /push/subscriptions ${JSON.stringify(cuerpo)}`,
      `cliente-a POST /auth/v1/logout?scope=${scope}`,
    ])
    expect(bajaLocal).toHaveBeenCalledOnce()
    expect(guardada()).toBeNull()
    expect(pedidos()).toBe(0)
    expect(cerro).toBe('ok')
  })

  it('B entra durante la baja del push: conserva sesión, avisos y pedidos', async () => {
    entra('cliente-a')
    const pedidos = await pedidosEnMemoria()
    const salidas = await import('../sign-out')
    const saliendo = salidas[salida]()
    // El service worker todavía no responde.
    if (scope === 'global') await llega('"all":true')
    entra('cliente-b')
    conAvisos()
    const cerro = await saliendo
    expect(guardada()).toBe('cliente-b')
    nadaDeB()
    expect(bajaLocal).not.toHaveBeenCalled()
    expect(pedidos()).toBe(1)
    expect(cerro).toBe('stale')
  })

  it('A sale con el token vencido y B entra al renovar: ninguna llamada sale firmada por B', async () => {
    entra('cliente-a', -60, 'sesion-a')
    conAvisos()
    const pedidos = await pedidosEnMemoria()
    const renovar = pausa<Response>()
    retener = { 'grant_type=refresh_token': renovar.espera }
    const salidas = await import('../sign-out')
    const saliendo = salidas[salida]()
    await llega('grant_type=refresh_token')
    entra('cliente-b')
    renovar.soltar(Response.json(sesionDe('cliente-a', 3600, 'sesion-a')))
    const cerro = await saliendo
    expect(guardada()).toBe('cliente-b')
    nadaDeB()
    expect(bajaLocal).not.toHaveBeenCalled()
    expect(pedidos()).toBe(1)
    expect(cerro).toBe('stale')
  })

  it('B entra mientras responde el cierre de A: conserva sesión y pedidos', async () => {
    entra('cliente-a')
    conAvisos()
    const pedidos = await pedidosEnMemoria()
    const cierre = pausa<Response>()
    retener = { '/logout': cierre.espera }
    const salidas = await import('../sign-out')
    const saliendo = salidas[salida]()
    await llega('/logout')
    entra('cliente-b')
    cierre.soltar(new Response(null, { status: 204 }))
    const cerro = await saliendo
    expect(guardada()).toBe('cliente-b')
    nadaDeB()
    expect(pedidos()).toBe(1)
    expect(cerro).toBe('stale')
  })

  it('la pantalla enseña a A y la sesión ya es de B: no se cierra la de B', async () => {
    entra('cliente-b')
    conAvisos()
    const salidas = await import('../sign-out')
    const cerro = await salidas[salida]('cliente-a')
    expect(guardada()).toBe('cliente-b')
    nadaDeB()
    expect(bajaLocal).not.toHaveBeenCalled()
    expect(cerro).toBe('stale')
  })
})

describe('limpieza de una sesión que el servidor desmintió', () => {
  /** Las dos pantallas que la hacen, con su código real. */
  const limpiezas = {
    'al volver de Google (host.tsx)': async () => {
      pendienteDeGoogle.valor = { v: 1, next: null, ts: Date.now() }
      const { resumeOnboardingIfPending } = await import('@/components/auth-onboarding/host')
      await resumeOnboardingIfPending()
    },
    'al abrir el checkout (use-checkout-auth.ts)': async () => {
      const { useCheckoutAuth } = await import('@/features/checkout/hooks/use-checkout-auth')
      useCheckoutAuth({ cart: { count: () => 1 }, cartHydrated: true, confirmed: false } as never)
      await vi.waitFor(() => expect(hoja.openSheet).toHaveBeenCalled())
    },
  }

  describe.each(Object.entries(limpiezas))('%s', (_n, limpiar) => {
    it.each([
      'session_not_found',
      'user_not_found',
    ])('%s de A con B ya dentro: B sigue', async (codigo) => {
      entra('cliente-a')
      const usuario = pausa<Response>()
      retener = { '/auth/v1/user': usuario.espera }
      const limpiando = limpiar()
      await llega('/auth/v1/user')
      entra('cliente-b')
      usuario.soltar(Response.json({ error_code: codigo, msg: 'no' }, { status: 403 }))
      await limpiando
      expect(guardada()).toBe('cliente-b')
      nadaDeB()
    })

    it.each([
      'session_not_found',
      'user_not_found',
    ])('%s de A sin nadie más: se limpia', async (codigo) => {
      entra('cliente-a')
      retener = {
        '/auth/v1/user': Promise.resolve(
          Response.json({ error_code: codigo, msg: 'no' }, { status: 403 }),
        ),
      }
      await limpiar()
      expect(guardada()).toBeNull()
    })
  })
})
