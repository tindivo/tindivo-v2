// @vitest-environment jsdom
import { stringToBase64URL } from '@supabase/ssr'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindSessionOwner, resetSessionScopeForTests } from '@/lib/session-scope'
import { signOutEverywhereDevice } from '@/lib/sign-out'
import { getSupabaseBrowser } from '@/lib/supabase/client'

/**
 * «Perdí mi teléfono» con `@supabase/auth-js` de verdad (CAX-D-014): la librería se calla el 401, 403 o 404 de
 * `/logout`. `/perfil` solo navega con `ok`; si esto lanza, avisa. Aquí se simulan la red y las cookies.
 */
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://auth.test'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
})

const CLAVE = 'tindivo-driver-auth'
const b64 = (o: unknown) => stringToBase64URL(JSON.stringify(o))
let sesiones = 0
let logout: () => Response = () => new Response(null, { status: 204 })
let llegaron: string[] = []

function entra(id: string) {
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
