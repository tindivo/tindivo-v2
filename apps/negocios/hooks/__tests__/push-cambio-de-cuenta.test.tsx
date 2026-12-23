// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * CAX-D-009: el navegador tiene UNA suscripción y el panel sigue vivo al cambiar de cuenta. Un alta o un sondeo que
 * empezó A no puede registrarla como B ni quitársela. Aquí son reales el hook, el componente que repara, el cliente HTTP
 * y `@tindivo/ui`; se simulan el navegador y un servidor que recuerda de quién es cada endpoint.
 */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'AAAA'
})
let sesion: { user: { id: string }; access_token: string } | null = null
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: sesion } }) },
  }),
}))

const { PushManager } = await import('@/components/push-manager')
const { usePushStatus } = await import('../use-push-status')
const { bindSessionOwner } = await import('@/lib/session-scope')

type Sub = { endpoint: string; unsubscribe: () => Promise<boolean>; toJSON: () => unknown }
let viva: Sub | null = null
let creadas = 0
/** endpoint → cuenta, como `push_subscriptions`. */
let filas: Map<string, string> = new Map()
let peticiones: string[] = []
/** Retiene la RESPUESTA de la próxima petición que coincida; el servidor ya la procesó. */
let retener: { que: string; soltar?: () => void } | null = null
let swListo: () => void = () => {}

function suscribir(): Sub {
  creadas++
  const sub: Sub = {
    endpoint: `https://push.example/${creadas}`,
    unsubscribe: async () => {
      if (viva === sub) viva = null
      return true
    },
    toJSON: () => ({ endpoint: sub.endpoint, keys: { p256dh: 'p', auth: 'a' } }),
  }
  viva = sub
  return sub
}

async function servidor(url: string, init: RequestInit): Promise<Response> {
  const quien = new Headers(init.headers).get('authorization')?.replace('Bearer tok-', '') ?? ''
  const u = new URL(url)
  const que = `${init.method} ${u.pathname.replace('/api/v1/push/subscriptions', '') || '/'} ${quien}`
  peticiones.push(que)
  const cuerpo = init.body ? (JSON.parse(String(init.body)) as { endpoint: string }) : null
  let data: unknown = {}
  if (init.method === 'POST' && cuerpo) filas.set(cuerpo.endpoint, quien)
  if (init.method === 'DELETE' && cuerpo) filas.delete(cuerpo.endpoint)
  if (u.pathname.endsWith('/me')) {
    const dueno = filas.get(u.searchParams.get('endpoint') ?? '')
    data = { owned: dueno === quien, exists: dueno !== undefined }
  }
  if (retener?.que === que && !retener.soltar) {
    const esta = retener
    await new Promise<void>((r) => {
      esta.soltar = r
    })
  }
  return new Response(JSON.stringify({ data }), { status: 200 })
}

function entra(id: string) {
  sesion = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}
const reposar = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))))
const retenida = () => vi.waitFor(() => expect(retener?.soltar).toBeTypeOf('function'))

function navegador(listo: Promise<unknown>) {
  const reg = {
    pushManager: { getSubscription: async () => viva, subscribe: async () => suscribir() },
  }
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: async () => reg,
      ready: listo.then(() => reg),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
}

beforeEach(() => {
  viva = null
  filas = new Map()
  peticiones = []
  retener = null
  localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => servidor(url, init))
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', {
    permission: 'granted',
    requestPermission: async () => 'granted',
  })
  navegador(Promise.resolve())
  entra('a')
})
afterEach(() => {
  cleanup()
  bindSessionOwner(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Lo que tiene que quedar siempre: el navegador suscrito y su fila a nombre de B. */
function losAvisosSonDeB() {
  expect(viva).not.toBeNull()
  expect(filas.get(viva?.endpoint ?? '')).toBe('b')
}

describe('PushManager · con A dentro entra B', () => {
  it('B se queda con los avisos sin esperar al sondeo de 60 s', async () => {
    render(<PushManager />)
    await reposar()
    expect(filas.get(viva?.endpoint ?? '')).toBe('a')
    act(() => entra('b'))
    await reposar()
    losAvisosSonDeB()
  })

  it('el alta de A espera al service worker y entra B: no sale firmada por otra cuenta y queda B', async () => {
    navegador(
      new Promise<void>((r) => {
        swListo = r
      }),
    )
    const { result } = renderHook(() => usePushStatus())
    let alta: Promise<boolean> = Promise.resolve(true)
    act(() => {
      alta = result.current.enable()
    })
    await reposar()
    act(() => entra('b'))
    await act(async () => {
      swListo()
      expect(await alta).toBe(false)
    })
    expect(peticiones.filter((p) => p.startsWith('POST'))).toEqual([])
  })

  it('el alta de A ya salió y su respuesta tarda: la de B va después y es la que vale', async () => {
    retener = { que: 'POST / a' }
    render(<PushManager />)
    await retenida()
    act(() => entra('b'))
    await reposar()
    await act(async () => retener?.soltar?.())
    await reposar()
    losAvisosSonDeB()
    expect(peticiones.filter((p) => p.startsWith('POST')).at(-1)).toBe('POST / b')
  })

  it('un sondeo de A responde «no es tuya» cuando B ya la registró: B la conserva', async () => {
    const sub = suscribir()
    retener = { que: 'GET /me a' }
    render(<PushManager />)
    await retenida()
    // B entra y registra ese mismo endpoint; la respuesta vieja de A llega después.
    filas.set(sub.endpoint, 'b')
    act(() => entra('b'))
    await reposar()
    await act(async () => retener?.soltar?.())
    await reposar()
    expect(viva).toBe(sub)
    losAvisosSonDeB()
  })
})

describe('usePushStatus', () => {
  it('misma cuenta: un sondeo anterior al alta responde tarde y no deshace el alta', async () => {
    const sub = suscribir()
    retener = { que: 'GET /me a' }
    const { result } = renderHook(() => usePushStatus())
    await retenida()
    await act(async () => {
      expect(await result.current.enable()).toBe(true)
    })
    await act(async () => retener?.soltar?.())
    await reposar()
    expect(viva).toBe(sub)
    expect(result.current.status).toBe('subscribed')
  })

  it('A apaga los avisos, entra B mientras se espera: no se le quitan ni arranca muda', async () => {
    const sub = suscribir()
    filas.set(sub.endpoint, 'a')
    const { result } = renderHook(() => usePushStatus())
    await reposar()
    navegador(
      new Promise<void>((r) => {
        swListo = r
      }),
    )
    let apagado: Promise<boolean> = Promise.resolve(true)
    act(() => {
      apagado = result.current.disable()
    })
    filas.set(sub.endpoint, 'b')
    act(() => entra('b'))
    await act(async () => {
      swListo()
      expect(await apagado).toBe(false)
    })
    expect(peticiones.some((p) => p.startsWith('DELETE'))).toBe(false)
    expect(localStorage.getItem('tindivo:push:apagado')).toBeNull()
    losAvisosSonDeB()
  })

  it('con la misma cuenta, apagar y encender siguen funcionando (control)', async () => {
    const { result } = renderHook(() => usePushStatus())
    await act(async () => {
      expect(await result.current.enable()).toBe(true)
    })
    expect(filas.get(viva?.endpoint ?? '')).toBe('a')
    await act(async () => {
      expect(await result.current.disable()).toBe(true)
    })
    expect(viva).toBeNull()
    expect(filas.size).toBe(0)
    expect(result.current.status).toBe('off')
  })
})
