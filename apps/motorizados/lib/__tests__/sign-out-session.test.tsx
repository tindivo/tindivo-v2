// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-005, revisión ajena, quinta pasada: acciones de cuenta de A que esperaban algo y después actuaban sobre la sesión
 * vigente, que podía ser ya la de B.
 *
 * - Baja del push (`unsubscribe`): esperaba al service worker y a la suscripción, y el DELETE salía como B.
 * - «Cerrar sesión» (`signOutThisDevice`): tras la baja del push cerraba la sesión vigente, la de B.
 * - «Cerrar sesión en todos los dispositivos» (`signOutEverywhereDevice`): si el DELETE se abortaba por el cambio de
 *   cuenta, seguía y revocaba TODAS las sesiones de B.
 *
 * Ahora cada una fija la identidad al empezar y corta antes de actuar si la cuenta cambió. Un fallo de red sigue
 * como antes: quien pidió salir, sale.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
/** Si no es `null`, la próxima lectura de sesión espera hasta que se llame a lo que deja aquí. */
let lecturaPendiente: Array<() => void> | null = null
function lecturaDiferida(): () => void {
  const cola: Array<() => void> = []
  lecturaPendiente = cola
  return () => {
    for (const f of cola) f()
  }
}
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: () => {
        const soltar = lecturaPendiente
        if (!soltar) return Promise.resolve({ data: { session: sesionActual } })
        lecturaPendiente = null
        // La sesión se lee al soltar, no al pedir: así cambia en medio de la lectura.
        return new Promise((r) => soltar.push(() => r({ data: { session: sesionActual } })))
      },
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}))

const signOutLocal = vi.fn(async (..._a: unknown[]) => ({ error: null }))
const signOutEverywhere = vi.fn(async (..._a: unknown[]) => ({ error: null }))
vi.mock('@tindivo/supabase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tindivo/supabase')>()),
  signOutLocal: (...a: unknown[]) => signOutLocal(...a),
  signOutEverywhere: (...a: unknown[]) => signOutEverywhere(...a),
}))
/** La baja local del push en este navegador: espera hasta `soltarDrop()`. */
let soltarDrop: () => void = () => {}
const dropLocalPushSubscription = vi.fn(
  (_seguir?: () => Promise<boolean>) =>
    new Promise<boolean>((r) => {
      soltarDrop = () => r(true)
    }),
)
vi.mock('@tindivo/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tindivo/ui')>()),
  dropLocalPushSubscription: (seguir?: () => Promise<boolean>) => dropLocalPushSubscription(seguir),
}))

type Pendiente = {
  method: string
  path: string
  auth: string | null
  resolve: (r: Response) => void
  reject: (e: unknown) => void
}
const enviadas: Pendiente[] = []
vi.stubGlobal(
  'fetch',
  (url: string, init: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      enviadas.push({
        method: init.method ?? 'GET',
        path: new URL(url).pathname.replace('/api/v1', ''),
        auth: new Headers(init.headers).get('authorization'),
        resolve,
        reject,
      })
    }),
)

/** El service worker: `ready` espera hasta `soltarSw()`. Sin `Notification`, `checkStatus` no hace nada al montar. */
let soltarSw: () => void = () => {}
const subUnsubscribe = vi.fn(async () => true)
Object.defineProperty(navigator, 'serviceWorker', {
  configurable: true,
  value: {
    get ready() {
      return new Promise((r) => {
        soltarSw = () =>
          r({
            pushManager: {
              getSubscription: async () => ({
                endpoint: 'https://push/ep-1',
                unsubscribe: subUnsubscribe,
              }),
            },
          })
      })
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  },
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { signOutEverywhereDevice, signOutThisDevice } = await import('../sign-out')
const { usePushSubscription } = await import('@/hooks/use-push-subscription')

function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}
const deletes = () => enviadas.filter((e) => e.method === 'DELETE')

beforeEach(() => {
  enviadas.length = 0
  sesionActual = null
  lecturaPendiente = null
  signOutLocal.mockClear()
  signOutEverywhere.mockClear()
  dropLocalPushSubscription.mockClear()
  subUnsubscribe.mockClear()
  resetSessionScopeForTests()
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('baja del push: la de A no sale como B', () => {
  it('A da de baja el push, entra B mientras se espera al service worker: ni DELETE ni baja local', async () => {
    entra('a')
    const push = renderHook(() => usePushSubscription())
    let resultado: Promise<boolean> = Promise.resolve(true)
    act(() => {
      resultado = push.result.current.unsubscribe()
    })
    entra('b')
    soltarSw()

    expect(await resultado).toBe(false)
    expect(deletes()).toEqual([])
    expect(subUnsubscribe).not.toHaveBeenCalled()
  })

  it('el DELETE de A sale, entra B mientras responde: no se da de baja el push del equipo, que ya es de B', async () => {
    entra('a')
    const push = renderHook(() => usePushSubscription())
    let resultado: Promise<boolean> = Promise.resolve(true)
    act(() => {
      resultado = push.result.current.unsubscribe()
    })
    soltarSw()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    expect(deletes()[0]?.auth).toBe('Bearer tok-a')
    entra('b')
    deletes()[0]?.resolve(new Response(null, { status: 204 }))

    expect(await resultado).toBe(false)
    expect(subUnsubscribe).not.toHaveBeenCalled()
  })

  it('con la misma cuenta, el DELETE sale con el token de A y se da de baja local (control)', async () => {
    entra('a')
    const push = renderHook(() => usePushSubscription())
    let resultado: Promise<boolean> = Promise.resolve(false)
    act(() => {
      resultado = push.result.current.unsubscribe()
    })
    soltarSw()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    expect(deletes()[0]).toEqual(
      expect.objectContaining({ path: '/push/subscriptions', auth: 'Bearer tok-a' }),
    )
    deletes()[0]?.resolve(new Response(null, { status: 204 }))
    expect(await resultado).toBe(true)
    expect(subUnsubscribe).toHaveBeenCalledTimes(1)
  })
})

describe('«Cerrar sesión» de A no cierra la de B', () => {
  it('A cierra sesión, entra B mientras se da de baja el push: la sesión de B sigue abierta', async () => {
    entra('a')
    let soltarBaja: () => void = () => {}
    const baja = vi.fn(
      () =>
        new Promise<boolean>((r) => {
          soltarBaja = () => r(true)
        }),
    )
    const salida = signOutThisDevice(baja)
    entra('b')
    soltarBaja()

    expect(await salida).toBe('stale')
    expect(signOutLocal).not.toHaveBeenCalled()
  })

  it('con la misma cuenta, cierra la sesión aunque la baja del push falle (control)', async () => {
    entra('a')
    const salida = signOutThisDevice(async () => {
      throw new TypeError('Failed to fetch')
    })
    expect(await salida).toBe('ok')
    // Dice quién pulsó: es lo que impide que el cierre borre la sesión de quien entre mientras tanto (CAX-D-008).
    expect(signOutLocal).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'a')
  })
})

describe('«Cerrar sesión en todos los dispositivos» de A no revoca las de B', () => {
  it('entra B antes de que salga el DELETE (se aborta): ni baja local ni revocación', async () => {
    entra('a')
    const salida = signOutEverywhereDevice()
    entra('b')

    expect(await salida).toBe('stale')
    expect(deletes()).toEqual([])
    expect(dropLocalPushSubscription).not.toHaveBeenCalled()
    expect(signOutEverywhere).not.toHaveBeenCalled()
  })

  it('la sesión ya es de B pero aún no se avisó al ámbito: el DELETE se aborta y no se revoca nada', async () => {
    entra('a')
    const soltarLectura = lecturaDiferida()
    const salida = signOutEverywhereDevice()
    sesionActual = { user: { id: 'b' }, access_token: 'tok-b' }
    soltarLectura()

    expect(await salida).toBe('stale')
    expect(deletes()).toEqual([])
    expect(dropLocalPushSubscription).not.toHaveBeenCalled()
    expect(signOutEverywhere).not.toHaveBeenCalled()
  })

  it('el DELETE de A sale, entra B mientras responde: ni baja local ni revocación', async () => {
    entra('a')
    const salida = signOutEverywhereDevice()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    expect(deletes()[0]?.auth).toBe('Bearer tok-a')
    entra('b')
    deletes()[0]?.resolve(new Response(null, { status: 204 }))

    expect(await salida).toBe('stale')
    expect(dropLocalPushSubscription).not.toHaveBeenCalled()
    expect(signOutEverywhere).not.toHaveBeenCalled()
  })

  it('entra B mientras se da de baja el push local: no se revocan las sesiones de B', async () => {
    entra('a')
    const salida = signOutEverywhereDevice()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    deletes()[0]?.resolve(new Response(null, { status: 204 }))
    await vi.waitFor(() => expect(dropLocalPushSubscription).toHaveBeenCalledTimes(1))
    entra('b')
    soltarDrop()

    expect(await salida).toBe('stale')
    expect(signOutEverywhere).not.toHaveBeenCalled()
  })

  it('H-1: el servidor no confirma la revocación (sin red o 5xx): se lanza, no se da por cerrada', async () => {
    entra('a')
    signOutEverywhere.mockImplementationOnce(async () => ({
      error: { message: 'Failed to fetch' } as never,
    }))
    const salida = signOutEverywhereDevice()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    deletes()[0]?.resolve(new Response(null, { status: 204 }))
    await vi.waitFor(() => expect(dropLocalPushSubscription).toHaveBeenCalledTimes(1))
    soltarDrop()

    await expect(salida).rejects.toMatchObject({ message: 'Failed to fetch' })
  })

  it('H-3: la guarda de la baja local corta si entra B durante la espera (no se quita su push)', async () => {
    entra('a')
    const salida = signOutEverywhereDevice()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    deletes()[0]?.resolve(new Response(null, { status: 204 }))
    await vi.waitFor(() => expect(dropLocalPushSubscription).toHaveBeenCalledTimes(1))
    // La guarda que recibe la baja local debe responder «ya no es A».
    const guarda = dropLocalPushSubscription.mock.calls[0]?.[0] as
      | (() => Promise<boolean>)
      | undefined
    entra('b')
    expect(await guarda?.()).toBe(false)
    soltarDrop()

    expect(await salida).toBe('stale')
    expect(signOutEverywhere).not.toHaveBeenCalled()
  })

  it('H-1 local: sin red el cierre de este dispositivo devuelve error y no se da por hecho', async () => {
    entra('a')
    signOutLocal.mockImplementationOnce(async () => ({
      error: { message: 'Failed to fetch' } as never,
    }))
    const salida = signOutThisDevice(async () => true)

    expect(await salida).toBe('error')
  })

  it('R-2 local: el cierre de A falla cuando ya entró B: es «stale», el aviso no sale en la pantalla de B', async () => {
    entra('a')
    signOutLocal.mockImplementationOnce(async () => {
      entra('b')
      return { error: { message: 'Failed to fetch' } as never }
    })

    expect(await signOutThisDevice(async () => true)).toBe('stale')
  })

  it('R-2 global: la revocación de A falla cuando ya entró B: es «stale», no se lanza', async () => {
    entra('a')
    signOutEverywhere.mockImplementationOnce(async () => {
      entra('b')
      return { error: { message: 'Failed to fetch' } as never }
    })
    const salida = signOutEverywhereDevice()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    deletes()[0]?.resolve(new Response(null, { status: 204 }))
    await vi.waitFor(() => expect(dropLocalPushSubscription).toHaveBeenCalledTimes(1))
    soltarDrop()

    expect(await salida).toBe('stale')
  })

  it('S-1: la sesión de A muere durante la revocación y no entra nadie: se lanza, para que A lo sepa', async () => {
    entra('a')
    signOutEverywhere.mockImplementationOnce(async () => {
      sesionActual = null
      bindSessionOwner(null)
      return { error: { message: 'Invalid Refresh Token' } as never }
    })
    const salida = signOutEverywhereDevice()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    deletes()[0]?.resolve(new Response(null, { status: 204 }))
    await vi.waitFor(() => expect(dropLocalPushSubscription).toHaveBeenCalledTimes(1))
    soltarDrop()

    await expect(salida).rejects.toMatchObject({ message: 'Invalid Refresh Token' })
  })

  it('S-1: la sesión de A muere mientras responde el DELETE y no entra nadie: se lanza, no se revocó nada', async () => {
    entra('a')
    const salida = signOutEverywhereDevice()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    sesionActual = null
    bindSessionOwner(null)
    deletes()[0]?.resolve(new Response(null, { status: 204 }))

    await expect(salida).rejects.toThrow('sin revocar')
    expect(signOutEverywhere).not.toHaveBeenCalled()
  })

  it('S-1: la sesión de A muere antes de que salga el DELETE y no entra nadie: se lanza', async () => {
    entra('a')
    const soltarLectura = lecturaDiferida()
    const salida = signOutEverywhereDevice()
    sesionActual = null
    bindSessionOwner(null)
    soltarLectura()

    await expect(salida).rejects.toThrow('sin revocar')
    expect(deletes()).toHaveLength(0)
    expect(signOutEverywhere).not.toHaveBeenCalled()
  })

  it('con la misma cuenta y el DELETE sin red, sale igual: A quiere salir (control)', async () => {
    entra('a')
    const salida = signOutEverywhereDevice()
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    deletes()[0]?.reject(new TypeError('Failed to fetch'))
    await vi.waitFor(() => expect(dropLocalPushSubscription).toHaveBeenCalledTimes(1))
    soltarDrop()

    expect(await salida).toBe('ok')
    expect(signOutEverywhere).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'a')
  })
})
