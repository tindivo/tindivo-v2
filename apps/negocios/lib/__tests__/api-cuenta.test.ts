// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * CAX-D-002: el token se lee de forma asíncrona, después de decidir. Si mientras tanto entra otra cuenta, la petición
 * de A salía firmada por B. Aquí la lectura de la sesión se retiene DESPUÉS de superar todas las guardas; solo se
 * sustituyen la sesión, la red y el navegador: el cliente HTTP y la baja del push son los reales.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesion: Sesion = null
let retenida: { soltar: () => void } | null = null
let retener = false
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => {
        if (retener) {
          retener = false
          await new Promise<void>((soltar) => {
            retenida = { soltar }
          })
        }
        return { data: { session: sesion } }
      },
    },
  }),
}))
const cerrar = vi.fn()
vi.mock('@tindivo/supabase', () => ({
  // Lo que hace el helper real con la sesión de otra cuenta (probado con la librería en packages/supabase).
  closeLocalSession: async (_client: unknown, account?: string) => {
    if (account !== sesion?.user.id) return 'stale'
    cerrar(account)
    return 'ok'
  },
}))

const { api, apiFor } = await import('@/lib/api')
const { bindSessionOwner, StaleSessionError } = await import('@/lib/session-scope')
const { signOutDevice } = await import('@/lib/sign-out')

const cuenta = (id: string) => ({ user: { id }, access_token: `tok-${id}` })
const red = vi.fn<typeof fetch>()
const enviadas = () =>
  red.mock.calls.map(([, init]) => [init?.method, new Headers(init?.headers).get('authorization')])
const subUnsubscribe = vi.fn(async () => true)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  red.mockReset()
  red.mockImplementation(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', red)
  retener = false
  retenida = null
  cerrar.mockClear()
  subUnsubscribe.mockClear()
  sesion = cuenta('a')
  bindSessionOwner('a')
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { permission: 'granted' })
  const sub = { endpoint: 'https://push.example/tablet', unsubscribe: subUnsubscribe }
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { ready: Promise.resolve({ pushManager: { getSubscription: async () => sub } }) },
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  bindSessionOwner(null)
})

/** Entra B mientras se lee el token. `avisada`: si el panel ya se enteró o la sesión cambió hace un instante. */
async function entraB(avisada: boolean) {
  await vi.waitFor(() => expect(retenida).not.toBeNull())
  sesion = cuenta('b')
  if (avisada) bindSessionOwner('b')
  retenida?.soltar()
}

describe.each([
  ['el panel ya sabe que entró B', true],
  ['el panel todavía no se enteró', false],
])('entra B mientras se lee el token de A: %s', (_caso, avisada) => {
  it.each([
    ['escritura', () => api.post('/x', {}, 'clave')],
    ['lectura', () => api.get('/x')],
    ['descarga', () => api.getBlob('/x')],
  ])('la %s de A no sale', async (_que, pedir) => {
    retener = true
    const r = pedir().then(
      () => 'salió',
      (e: unknown) => e,
    )
    await entraB(avisada)
    expect(await r).toBeInstanceOf(StaleSessionError)
    expect(red).not.toHaveBeenCalled()
  })

  it('cerrar sesión: no sale el DELETE con el token de B, no se toca su suscripción ni su sesión', async () => {
    retener = true
    const salida = signOutDevice()
    await entraB(avisada)
    expect(await salida).toBe('stale')
    expect(red).not.toHaveBeenCalled()
    expect(subUnsubscribe).not.toHaveBeenCalled()
    expect(cerrar).not.toHaveBeenCalled()
  })
})

it('con la misma cuenta firma con su token, también si se refrescó (control)', async () => {
  retener = true
  const r = api.post('/x', {})
  await vi.waitFor(() => expect(retenida).not.toBeNull())
  sesion = { user: { id: 'a' }, access_token: 'tok-a2' }
  retenida?.soltar()
  await r
  expect(enviadas()).toEqual([['POST', 'Bearer tok-a2']])
})

it('cerrar sesión con la misma cuenta da de baja el push con su token (control)', async () => {
  expect(await signOutDevice()).toBe('ok')
  expect(enviadas()).toEqual([['DELETE', 'Bearer tok-a']])
  expect(subUnsubscribe).toHaveBeenCalledTimes(1)
})

it('al arrancar, sin dueña conocida todavía, firma con la sesión que haya', async () => {
  bindSessionOwner(null)
  await api.get('/x')
  expect(enviadas()).toEqual([['GET', 'Bearer tok-a']])
})

it('una acción de varios pasos fija la cuenta una vez: su segundo paso no sale como B', async () => {
  const deA = apiFor('a')
  await deA.post('/1', {})
  sesion = cuenta('b')
  bindSessionOwner('b')
  await expect(deA.post('/2', {})).rejects.toBeInstanceOf(StaleSessionError)
  expect(red).toHaveBeenCalledTimes(1)
})
