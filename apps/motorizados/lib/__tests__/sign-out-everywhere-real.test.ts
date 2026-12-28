// @vitest-environment jsdom
import { stringToBase64URL } from '@supabase/ssr'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindSessionOwner, resetSessionScopeForTests } from '@/lib/session-scope'
import { signOutEverywhereDevice, signOutThisDevice } from '@/lib/sign-out'
import { getSupabaseBrowser } from '@/lib/supabase/client'

/**
 * «Perdí mi teléfono» con `@supabase/auth-js` de verdad (CAX-D-014): la librería se calla el 401, 403 o 404 de
 * `/logout`. `/perfil` solo navega con `ok`; si esto lanza, avisa. Aquí se simulan la red y las cookies.
 */
const candado = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://auth.test'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  /** Los Web Locks, siempre libres. `quitar`: otra pestaña se cansa de esperar y le quita el suyo a auth-js. */
  const candado = { quitar: () => {} }
  const request = (name: string, _o: unknown, tarea: (l: { name: string }) => unknown) => {
    const robado = new Promise((_, falla) => {
      if (name.startsWith('lock:')) {
        candado.quitar = () => falla(new DOMException('robado', 'AbortError'))
      }
    })
    return Promise.race([tarea({ name }), robado])
  }
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
  return candado
})

const CLAVE = 'tindivo-driver-auth'
const b64 = (o: unknown) => stringToBase64URL(JSON.stringify(o))
let sesiones = 0
let logout: () => Response | Promise<Response> = () => new Response(null, { status: 204 })
let llegaron: string[] = []

/** Deja su sesión en las cookies, como hace otra pestaña: esta aún no se enteró. */
function guarda(id: string) {
  const exp = Math.floor(Date.now() / 1000) + 3600
  const datos = b64({ sub: id, session_id: `s${++sesiones}`, exp })
  const sesion = {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${datos}.${b64('firma')}`,
    refresh_token: `r${sesiones}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    user: { id, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
  }
  // biome-ignore lint/suspicious/noDocumentCookie: es donde la guarda la librería.
  document.cookie = `${CLAVE}=base64-${b64(sesion)}; path=/`
}
function entra(id: string) {
  guarda(id)
  bindSessionOwner(id)
}

beforeEach(() => {
  llegaron = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    llegaron.push(`${init.method ?? 'GET'} ${url.pathname}${url.search}`)
    return url.pathname.endsWith('/logout') ? logout() : new Response(null, { status: 204 })
  })
  entra('moto-a')
})
afterEach(async () => {
  resetSessionScopeForTests()
  await getSupabaseBrowser().auth.stopAutoRefresh()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('el servidor cerró todos: ok (control)', async () => {
  logout = () => new Response(null, { status: 204 })
  expect(await signOutEverywhereDevice()).toBe('ok')
  expect(llegaron.at(-1)).toBe('POST /auth/v1/logout?scope=global')
})

it.each([
  401, 403, 404,
])('el servidor rechaza el cierre con %i: se lanza, no se da por hecho', async (status) => {
  logout = () => Response.json({ error_code: 'x', msg: 'x' }, { status })
  await expect(signOutEverywhereDevice()).rejects.toMatchObject({
    code: 'global_sign_out_unconfirmed',
  })
  expect(llegaron.at(-1)).toBe('POST /auth/v1/logout?scope=global')
})

it.each([
  ['«Cerrar sesión»', () => signOutThisDevice(async () => {})],
  ['«en todos»', signOutEverywhereDevice],
])('%s: `/logout` no contesta y otra pestaña le quita el candado: avisa, no se queda esperando', async (_c, salir) => {
  let contesta = (_r: Response) => {}
  logout = () =>
    new Promise((r) => {
      contesta = r
    })
  const salida = salir().catch(() => 'lanza, y la página avisa')
  await vi.waitFor(() => expect(llegaron.at(-1)).toContain('/logout'))
  candado.quitar()
  try {
    expect(
      await Promise.race([salida, new Promise((r) => setTimeout(r, 1_000, 'espera'))]),
    ).toMatch(/^(error|lanza, y la página avisa)$/)
  } finally {
    contesta(new Response(null, { status: 500 }))
  }
})

it.each([
  ['«Cerrar sesión»', () => signOutThisDevice(async () => {})],
  ['«en todos»', signOutEverywhereDevice],
])('%s: entró otra cuenta y esta pestaña aún no se enteró: no se avisa de lo ajeno', async (_c, salir) => {
  logout = () => {
    guarda('moto-b')
    return new Response(null, { status: 500 })
  }
  expect(await salir()).toBe('stale')
})
