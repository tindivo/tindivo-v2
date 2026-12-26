// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/**
 * D-R2-5 en el admin: mientras «Cerrar sesión» espera al servidor, otra pestaña (una copia nueva de los módulos sobre el
 * mismo `localStorage`) no vuelve a dar de alta los avisos de quien se va; si la salida falla, se recuperan.
 */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'AAAA'
})
type Sesion = { user: { id: string }; access_token: string }
let sesion: Sesion | null = null
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({ data: { session: sesion } }),
      onAuthStateChange: (cb: (evento: string, s: Sesion | null) => void) => {
        cb('INITIAL_SESSION', sesion)
        return { data: { subscription: { unsubscribe: () => {} } } }
      },
    },
  }),
}))
let contestar: ((r: 'ok' | 'error') => void) | null = null
vi.mock('@tindivo/supabase', () => ({
  closeLocalSession: () =>
    new Promise((r) => {
      contestar = (como) => {
        if (como === 'ok') sesion = null
        r(como)
      }
    }),
}))

let suscrita = false
let registrada = false
const sub = {
  endpoint: 'https://push.example/1',
  toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } }),
  unsubscribe: async () => {
    suscrita = false
    return true
  },
}
const reg = {
  pushManager: {
    getSubscription: async () => (suscrita ? sub : null),
    subscribe: async () => {
      suscrita = true
      return sub
    },
  },
}

const reposar = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))))
async function abrirPestana() {
  vi.resetModules()
  const { bindSessionOwner } = await import('@/lib/session-scope')
  bindSessionOwner(sesion?.user.id ?? null)
  const { PushManager } = await import('@/components/push-manager')
  const { signOutDevice } = await import('@/lib/sign-out')
  render(<PushManager />)
  await reposar()
  return signOutDevice
}
async function pulsarSalir(salir: () => Promise<string>) {
  contestar = null
  const fin = salir()
  await vi.waitFor(() => expect(contestar).not.toBeNull())
  return async (como: 'ok' | 'error') => {
    await act(async () => {
      contestar?.(como)
      expect(await fin).toBe(como)
    })
    await reposar()
  }
}

beforeEach(() => {
  localStorage.clear()
  suscrita = false
  registrada = false
  sesion = { user: { id: 'a' }, access_token: 'tok-a' }
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: async () => 'granted' })
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    registrada = init.method === 'POST'
    return new Response('{}', { status: 200 })
  })
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: async () => reg, ready: Promise.resolve(reg) },
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('otra pestaña se abre mientras el cierre espera: no repone los avisos, y al salir el equipo no suena', async () => {
  const salir = await abrirPestana()
  expect(registrada).toBe(true)
  const terminar = await pulsarSalir(salir)
  expect(registrada).toBe(false)
  await abrirPestana()
  expect(registrada).toBe(false)
  await terminar('ok')
  expect({ suscrita, registrada }).toEqual({ suscrita: false, registrada: false })
})

it('la salida falla y sigue dentro: recupera los avisos sin recargar', async () => {
  const salir = await abrirPestana()
  const terminar = await pulsarSalir(salir)
  await terminar('error')
  expect({ suscrita, registrada }).toEqual({ suscrita: true, registrada: true })
})
