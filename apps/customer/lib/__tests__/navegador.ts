import { stringFromBase64URL, stringToBase64URL } from '@supabase/ssr'
import { vi } from 'vitest'

/**
 * El navegador y el servidor de las pruebas de salida (`salir-y-borrar.test.tsx`). Son reales las pantallas, los módulos
 * de esta web, `@tindivo/ui` y `@supabase/auth-js`; aquí se simulan la red, el service worker y la sesión que otra
 * pestaña deja en las cookies. Cada «pestaña» es una copia nueva de los módulos sobre las mismas cookies, el mismo
 * `localStorage` y la misma suscripción del navegador.
 */

const CLAVE = 'tindivo-customer-auth'
let sesiones = 0
const b64 = (o: unknown) => stringToBase64URL(JSON.stringify(o))

export function sesionDe(id: string, segundos = 3600) {
  const exp = Math.floor(Date.now() / 1000) + segundos
  const datos = { sub: id, session_id: `s${++sesiones}`, exp }
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(datos)}.${b64('firma')}`,
    refresh_token: `r${sesiones}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    user: {
      id,
      email: `${id}@correo.pe`,
      aud: 'authenticated',
      app_metadata: {},
      user_metadata: {},
      created_at: '',
    },
  }
}

/** Entra esa cuenta desde otra pestaña. */
export function entra(id: string, segundos?: number, correo = `${id}@correo.pe`) {
  const sesion = sesionDe(id, segundos)
  sesion.user.email = correo
  // biome-ignore lint/suspicious/noDocumentCookie: es donde la guarda la librería.
  document.cookie = `${CLAVE}=base64-${b64(sesion)}; path=/`
}
export function guardada(): string | null {
  const texto = document.cookie.split('; ').find((c) => c.startsWith(`${CLAVE}=`))
  return texto ? JSON.parse(stringFromBase64URL(texto.slice(CLAVE.length + 8))).user.id : null
}
export function sinSesion() {
  // biome-ignore lint/suspicious/noDocumentCookie: ídem.
  document.cookie = `${CLAVE}=; path=/; max-age=0`
}

type Sub = { endpoint: string; unsubscribe: () => Promise<boolean>; toJSON: () => unknown }

export const red = {
  /** Lo que llegó al servidor, con la cuenta que lo firmaba. */
  llegaron: [] as string[],
  /** Lo que contesta a cada ruta en vez de lo normal. */
  responde: {} as Record<string, (url: URL, init: RequestInit) => Promise<Response> | Response>,
  /** endpoint → cuenta, como `push_subscriptions`. */
  filas: new Map<string, string>(),
  viva: null as Sub | null,
}
let creadas = 0
export function suscribir(): Sub {
  const sub: Sub = {
    endpoint: `https://push.test/${++creadas}`,
    unsubscribe: async () => {
      if (red.viva === sub) red.viva = null
      return true
    },
    toJSON: () => ({ endpoint: sub.endpoint, keys: { p256dh: 'p', auth: 'a' } }),
  }
  red.viva = sub
  return sub
}
/** De quién son los avisos que de verdad llegan a este aparato. */
export const suena = () => (red.viva && red.filas.get(red.viva.endpoint)) ?? null

function pushSubscriptions(quien: string, url: URL, init: RequestInit): Response {
  const cuerpo = init.body
    ? (JSON.parse(String(init.body)) as { endpoint?: string; all?: true })
    : {}
  if (quien === 'nadie') return new Response('{}', { status: 401 })
  if (init.method === 'POST' && cuerpo.endpoint) red.filas.set(cuerpo.endpoint, quien)
  if (init.method === 'DELETE') {
    if (cuerpo.endpoint) red.filas.delete(cuerpo.endpoint)
    if (cuerpo.all) for (const [e, q] of red.filas) if (q === quien) red.filas.delete(e)
  }
  const dueno = red.filas.get(url.searchParams.get('endpoint') ?? '')
  return Response.json({ data: { owned: dueno === quien, exists: dueno !== undefined } })
}

/**
 * Sin conexiones en vivo de verdad. Va fuera de `vi.stubGlobal` a propósito: Realtime reintenta con un temporizador, que
 * puede saltar cuando la prueba ya se desmontó y devolvió lo prestado. Con el WebSocket de jsdom eso tumbaba la batería
 * entera con todas las pruebas en verde (GitHub, 2026-12-29).
 */
globalThis.WebSocket = class {
  close() {}
  send() {}
} as unknown as typeof WebSocket

export function montarNavegador() {
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  sinSesion()
  red.llegaron = []
  red.responde = {}
  red.filas.clear()
  red.viva = null
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://auth.test')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon')
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://api.test')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', {
    permission: 'granted',
    requestPermission: async () => 'granted',
  })
  const pushManager = { getSubscription: async () => red.viva, subscribe: async () => suscribir() }
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      ready: Promise.resolve({ pushManager }),
      register: async () => ({}),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input)
    const token = (new Headers(init.headers).get('authorization') ?? '').split('.')[1]
    const quien = token ? (JSON.parse(stringFromBase64URL(token)).sub as string) : 'nadie'
    red.llegaron.push(`${quien} ${init.method ?? 'GET'} ${url.pathname}${url.search}`)
    const especial = Object.keys(red.responde).find((r) => url.href.includes(r))
    if (especial) return red.responde[especial]?.(url, init)
    if (url.pathname.startsWith('/push/subscriptions')) return pushSubscriptions(quien, url, init)
    if (url.pathname.endsWith('/security-notices')) return Response.json({ data: [] })
    if (url.pathname.startsWith('/rest/')) return Response.json([])
    if (url.pathname.endsWith('/user')) return Response.json(sesionDe(quien).user)
    return new Response(null, { status: 204 })
  })
}

/** Lo que llegó de verdad para cambiar algo: ni lecturas ni preguntas. */
export const cambios = () => red.llegaron.filter((l) => !l.includes(' GET '))
export const reposar = (ms = 30) => new Promise((r) => setTimeout(r, ms))
export function pausa<T>() {
  let soltar: (v: T) => void = () => {}
  const espera = new Promise<T>((r) => {
    soltar = r
  })
  return { espera, soltar }
}
