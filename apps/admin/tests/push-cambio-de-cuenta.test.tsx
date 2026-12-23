// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

/** CAX-D-009 en el admin: el alta automática de A espera al service worker; si entra B, no sale a nombre de B. */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'AAAA'
})
type Sesion = { user: { id: string }; access_token: string }
let sesion: Sesion
let avisar: (evento: string, s: Sesion) => void = () => {}
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({ data: { session: sesion } }),
      onAuthStateChange: (cb: typeof avisar) => {
        avisar = cb
        return { data: { subscription: { unsubscribe: () => {} } } }
      },
    },
  }),
}))
const { PushManager } = await import('@/components/push-manager')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Navegador con el permiso dado y una suscripción; `ready` lo decide cada prueba. */
function navegador(ready: () => Promise<unknown>) {
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: async () => 'granted' })
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: async () => reg,
      get ready() {
        return ready()
      },
    },
  })
}
const reg = {
  pushManager: {
    getSubscription: async () => ({
      toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } }),
    }),
  },
}
const entra = (id: string) => {
  sesion = { user: { id }, access_token: `tok-${id}` }
  avisar('SIGNED_IN', sesion)
}

it('A espera al service worker y entra B: hay un solo registro, el que pidió B', async () => {
  const altas: (() => void)[] = []
  navegador(() => new Promise((r) => altas.push(() => r(reg))))
  const firmas: (string | null)[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    firmas.push(new Headers(init.headers).get('authorization'))
    return new Response('{}', { status: 200 })
  })

  render(<PushManager />)
  act(() => entra('a'))
  await vi.waitFor(() => expect(altas).toHaveLength(1))
  act(() => entra('b'))
  await vi.waitFor(() => expect(altas).toHaveLength(2))
  for (const soltar of altas) soltar()
  await new Promise((r) => setTimeout(r, 30))
  expect(firmas).toEqual(['Bearer tok-b'])
})

it('el registro de A ya salió y tarda en llegar al servidor; entra B: el equipo queda a nombre de B', async () => {
  navegador(async () => reg)
  let dueno: string | null = null
  let llegaA: () => void = () => {}
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const quien = new Headers(init.headers).get('authorization')
    if (quien === 'Bearer tok-a') {
      await new Promise<void>((r) => {
        llegaA = r
      })
    }
    // El servidor se queda con el último que procesa.
    dueno = quien
    return new Response('{}', { status: 200 })
  })
  const reposar = () => new Promise((r) => setTimeout(r, 30))

  render(<PushManager />)
  act(() => entra('a'))
  await reposar()
  act(() => entra('b'))
  await reposar()
  llegaA()
  await reposar()
  expect(dueno).toBe('Bearer tok-b')
})
