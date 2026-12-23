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

it('A espera al service worker y entra B: hay un solo registro, el que pidió B', async () => {
  const altas: (() => void)[] = []
  const reg = {
    pushManager: {
      getSubscription: async () => ({
        toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } }),
      }),
    },
  }
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: async () => 'granted' })
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: async () => reg,
      get ready() {
        return new Promise((r) => altas.push(() => r(reg)))
      },
    },
  })
  const firmas: (string | null)[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    firmas.push(new Headers(init.headers).get('authorization'))
    return new Response('{}', { status: 200 })
  })
  const entra = (id: string) => {
    sesion = { user: { id }, access_token: `tok-${id}` }
    avisar('SIGNED_IN', sesion)
  }

  render(<PushManager />)
  act(() => entra('a'))
  await vi.waitFor(() => expect(altas).toHaveLength(1))
  act(() => entra('b'))
  await vi.waitFor(() => expect(altas).toHaveLength(2))
  for (const soltar of altas) soltar()
  await new Promise((r) => setTimeout(r, 30))
  expect(firmas).toEqual(['Bearer tok-b'])
})
