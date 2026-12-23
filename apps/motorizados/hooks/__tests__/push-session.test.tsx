// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * CAX-D-009: el alta, el sondeo y la baja del push son de la cuenta que los inició. La suscripción del navegador es una
 * sola para todo el teléfono: un alta de A que terminaba con B dentro salía firmada por B, y un sondeo viejo de A le
 * quitaba a B la suscripción que acababa de registrar.
 */

vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'AAAA')

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({ data: { session: sesionActual } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}))

type Pendiente = { method: string; auth: string | null; resolve: (r: Response) => void }
const enviadas: Pendiente[] = []
vi.stubGlobal(
  'fetch',
  (_url: string, init: RequestInit) =>
    new Promise<Response>((resolve) => {
      enviadas.push({
        method: init.method ?? 'GET',
        auth: new Headers(init.headers).get('authorization'),
        resolve,
      })
    }),
)
const de = (method: string) => enviadas.filter((e) => e.method === method)
const propiedad = (owned: boolean) =>
  new Response(JSON.stringify({ data: { owned, exists: true } }))
const hecho = () => new Response(null, { status: 204 })

/** La suscripción del navegador, compartida por todas las cuentas del teléfono. */
let suscripcion: { endpoint: string } | null = null
let swListo: Promise<void> = Promise.resolve()
const baja = vi.fn(async () => {
  suscripcion = null
  return true
})
const conMetodos = () =>
  suscripcion && {
    ...suscripcion,
    toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: baja,
  }
const pushManager = {
  getSubscription: async () => conMetodos(),
  subscribe: async () => {
    suscripcion = { endpoint: 'https://push/ep-1' }
    return conMetodos()
  },
}
vi.stubGlobal('Notification', { permission: 'granted' })
vi.stubGlobal('PushManager', class {})
Object.defineProperty(navigator, 'serviceWorker', {
  configurable: true,
  value: {
    get ready() {
      return swListo.then(() => ({ pushManager }))
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  },
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { usePushSubscription } = await import('../use-push-subscription')

function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}
/** Deja correr lo que ya puede avanzar. */
const reposo = () => act(() => new Promise<void>((r) => setTimeout(r, 10)))

beforeEach(() => {
  localStorage.clear()
  enviadas.length = 0
  suscripcion = null
  swListo = Promise.resolve()
  baja.mockClear()
  resetSessionScopeForTests()
})
afterEach(async () => {
  cleanup()
  for (const e of enviadas) e.resolve(hecho())
  await reposo()
  resetSessionScopeForTests()
})

describe('alta', () => {
  it('A la inicia, entra B mientras se espera al service worker: no sale nada, ni como A ni como B', async () => {
    entra('a')
    let soltarSw: () => void = () => {}
    swListo = new Promise((r) => {
      soltarSw = r
    })
    const push = renderHook(() => usePushSubscription())
    let resultado: Promise<unknown> = Promise.resolve()
    act(() => {
      resultado = push.result.current.subscribe()
    })
    await reposo()
    push.unmount()
    entra('b')
    soltarSw()

    expect(await resultado).toEqual({ ok: false, reason: 'no-session' })
    await reposo()
    expect(enviadas).toEqual([])
    expect(suscripcion).toBeNull()
  })

  it('el alta de A ya salió cuando entra B: la comprobación de B espera a que termine y recupera sus avisos', async () => {
    entra('a')
    const deA = renderHook(() => usePushSubscription())
    await vi.waitFor(() => expect(de('POST')).toHaveLength(1))
    expect(de('POST')[0]?.auth).toBe('Bearer tok-a')

    deA.unmount()
    entra('b')
    renderHook(() => usePushSubscription())
    await reposo()
    // Preguntar ahora daría una respuesta que el alta de A deja vieja un instante después.
    expect(de('GET')).toEqual([])

    de('POST')[0]?.resolve(hecho())
    await vi.waitFor(() => expect(de('GET')).toHaveLength(1))
    expect(de('GET')[0]?.auth).toBe('Bearer tok-b')
    de('GET')[0]?.resolve(propiedad(false))
    await vi.waitFor(() => expect(de('POST')).toHaveLength(2))
    expect(de('POST')[1]?.auth).toBe('Bearer tok-b')
    expect(suscripcion).not.toBeNull()
  })

  it('con la misma cuenta, se da de alta con su token (control)', async () => {
    entra('a')
    const push = renderHook(() => usePushSubscription())
    await vi.waitFor(() => expect(de('POST')).toHaveLength(1))
    de('POST')[0]?.resolve(hecho())
    await vi.waitFor(() => expect(push.result.current.status).toBe('subscribed'))
  })
})

describe('sondeo', () => {
  it('la respuesta «no es tuya» de A llega con B dentro: no se le quita la suscripción a B', async () => {
    suscripcion = { endpoint: 'https://push/ep-1' }
    entra('a')
    const push = renderHook(() => usePushSubscription())
    await vi.waitFor(() => expect(de('GET')).toHaveLength(1))
    push.unmount()
    entra('b')
    de('GET')[0]?.resolve(propiedad(false))
    await reposo()

    expect(baja).not.toHaveBeenCalled()
    expect(suscripcion).not.toBeNull()
    expect(de('POST')).toEqual([])
  })

  it('la sesión ya es de B aunque el ámbito aún diga A: tampoco se da de baja', async () => {
    suscripcion = { endpoint: 'https://push/ep-1' }
    entra('a')
    renderHook(() => usePushSubscription())
    await vi.waitFor(() => expect(de('GET')).toHaveLength(1))
    sesionActual = { user: { id: 'b' }, access_token: 'tok-b' }
    de('GET')[0]?.resolve(propiedad(false))
    await reposo()

    expect(baja).not.toHaveBeenCalled()
    expect(de('POST')).toEqual([])
  })

  it('con la misma cuenta, la que era de otra se cambia por una suya (control)', async () => {
    suscripcion = { endpoint: 'https://push/de-otra' }
    entra('a')
    renderHook(() => usePushSubscription())
    await vi.waitFor(() => expect(de('GET')).toHaveLength(1))
    de('GET')[0]?.resolve(propiedad(false))
    await vi.waitFor(() => expect(de('POST')).toHaveLength(1))
    expect(baja).toHaveBeenCalledTimes(1)
    expect(de('POST')[0]?.auth).toBe('Bearer tok-a')
  })
})

describe('baja', () => {
  it('espera al alta que está en vuelo: si no, el alta la desharía al llegar después', async () => {
    entra('a')
    const push = renderHook(() => usePushSubscription())
    await vi.waitFor(() => expect(de('POST')).toHaveLength(1))
    let resultado: Promise<boolean> = Promise.resolve(false)
    act(() => {
      resultado = push.result.current.unsubscribe()
    })
    await reposo()
    expect(de('DELETE')).toEqual([])

    de('POST')[0]?.resolve(hecho())
    await vi.waitFor(() => expect(de('DELETE')).toHaveLength(1))
    de('DELETE')[0]?.resolve(hecho())
    await act(async () => expect(await resultado).toBe(true))
    expect(suscripcion).toBeNull()
  })
})
