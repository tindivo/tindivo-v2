// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-R2-5: mientras «Cerrar sesión» espera al servidor, la sesión sigue viva y la baja del push ya se hizo. Ni esta
 * pestaña ni otra pueden volver a dar de alta los avisos de quien se va; si la salida falla, los recupera.
 *
 * Son reales el hook, el componente que repara, el cierre, el cliente HTTP y `@tindivo/ui`. Cada «pestaña» es una copia
 * nueva de los módulos sobre el mismo `localStorage`, la misma sesión y la misma suscripción del navegador.
 */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'AAAA'
})

const token = (id: string, login: string) =>
  `x.${btoa(JSON.stringify({ sub: id, session_id: login }))}.x`
type Sesion = { user: { id: string }; access_token: string } | null
let sesion: Sesion = null
/** Retiene la próxima lectura de la sesión DESPUÉS de leerla. */
let retenerLectura: Promise<void> | null = null
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => {
        const leida = sesion
        const espera = retenerLectura
        retenerLectura = null
        await espera
        return { data: { session: leida } }
      },
    },
  }),
}))
/** El cierre en el servidor espera hasta que la prueba decide. */
let contestar: (r: 'ok' | 'error') => void = () => {}
vi.mock('@tindivo/supabase', () => ({
  closeLocalSession: () =>
    new Promise((r) => {
      contestar = (como) => {
        if (como === 'ok') sesion = null
        r(como)
      }
    }),
}))

type Sub = { endpoint: string; unsubscribe: () => Promise<boolean>; toJSON: () => unknown }
let viva: Sub | null = null
let creadas = 0
/** endpoint → cuenta, como `push_subscriptions`. */
const filas = new Map<string, string>()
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
/** De quién son los avisos que de verdad llegan a este equipo. */
const suena = () => (viva && filas.get(viva.endpoint)) ?? null

let sinBaja = false
async function servidor(url: string, init: RequestInit): Promise<Response> {
  const bearer = new Headers(init.headers).get('authorization') ?? ''
  const quien = JSON.parse(atob(bearer.split('.')[1] ?? '')).sub as string
  const u = new URL(url)
  const cuerpo = init.body ? (JSON.parse(String(init.body)) as { endpoint: string }) : null
  if (init.method === 'POST' && cuerpo) filas.set(cuerpo.endpoint, quien)
  if (init.method === 'DELETE' && cuerpo) {
    if (sinBaja) throw new TypeError('Failed to fetch')
    filas.delete(cuerpo.endpoint)
  }
  const dueno = filas.get(u.searchParams.get('endpoint') ?? '')
  const data = { owned: dueno === quien, exists: dueno !== undefined }
  return new Response(JSON.stringify({ data }), { status: 200 })
}

const reposar = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))))
/** Volver a mirar la app: el sondeo de todas las pestañas. */
async function mirar() {
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
  await reposar()
}

async function abrirPestana() {
  vi.resetModules()
  const { bindSessionOwner } = await import('@/lib/session-scope')
  bindSessionOwner(sesion?.user.id ?? null)
  const { PushManager } = await import('@/components/push-manager')
  const { signOutDevice } = await import('@/lib/sign-out')
  const vista = render(<PushManager />)
  await reposar()
  return {
    salir: signOutDevice,
    cerrar: () => vista.unmount(),
    cuenta: (id: string | null) => act(() => bindSessionOwner(id)),
  }
}
/** Pulsa «Cerrar sesión» y llega hasta la espera al servidor, con la baja ya hecha. */
async function pulsarSalir(p: { salir: () => Promise<string> }) {
  contestar = () => {}
  const antes = contestar
  const fin = p.salir()
  await vi.waitFor(() => expect(contestar).not.toBe(antes))
  await reposar()
  return async (como: 'ok' | 'error') => {
    await act(async () => {
      contestar(como)
      expect(await fin).toBe(como)
    })
    await reposar()
  }
}

beforeEach(() => {
  viva = null
  filas.clear()
  sinBaja = false
  retenerLectura = null
  localStorage.clear()
  sesion = { user: { id: 'a' }, access_token: token('a', 's1') }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', servidor)
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: async () => 'granted' })
  const reg = {
    pushManager: { getSubscription: async () => viva, subscribe: async () => suscribir() },
  }
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: async () => reg,
      ready: Promise.resolve(reg),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('mientras el cierre espera', () => {
  it.each([
    ['esta pestaña', false],
    ['otra pestaña', true],
  ])('el sondeo de %s no repone los avisos de quien se va', async (_caso, dos) => {
    const una = await abrirPestana()
    if (dos) await abrirPestana()
    expect(suena()).toBe('a')
    const terminar = await pulsarSalir(una)
    await mirar()
    expect(suena()).toBeNull()
    await terminar('ok')
    await mirar()
    expect(viva).toBeNull()
    expect([...filas.values()]).toEqual([])
  })

  it('otra pestaña se abre a mitad del cierre: tampoco', async () => {
    const una = await abrirPestana()
    const terminar = await pulsarSalir(una)
    await abrirPestana()
    expect(suena()).toBeNull()
    await terminar('ok')
    expect(viva).toBeNull()
  })

  it('otra pestaña leyó la sesión antes del cierre y envía después: no queda dada de alta', async () => {
    const una = await abrirPestana()
    const otra = await abrirPestana()
    const terminar = await pulsarSalir(una)
    let seguir: () => void = () => {}
    const { apiFor } = await import('@/lib/api')
    const { isPushHeld } = await import('@tindivo/ui')
    retenerLectura = new Promise((r) => {
      seguir = r
    })
    const alta = apiFor('a', isPushHeld).post('/push/subscriptions', suscribir().toJSON())
    alta.catch(() => {})
    await terminar('ok')
    seguir()
    await expect(alta).rejects.toThrow('La sesión cambió')
    expect(suena()).toBeNull()
    otra.cerrar()
  })
})

describe('el cierre termina', () => {
  it('una pestaña con la versión anterior los repuso mientras tanto: al salir, el equipo deja de sonar', async () => {
    const una = await abrirPestana()
    const terminar = await pulsarSalir(una)
    filas.set(suscribir().endpoint, 'a')
    expect(suena()).toBe('a')
    await terminar('ok')
    expect(viva).toBeNull()
  })

  it('la baja falló por la red y la salida no: el equipo tampoco sigue sonando', async () => {
    const una = await abrirPestana()
    sinBaja = true
    const terminar = await pulsarSalir(una)
    expect(suena()).toBe('a')
    await terminar('ok')
    expect(viva).toBeNull()
  })

  it.each([
    ['en esta pestaña', false],
    ['solo queda otra pestaña', true],
  ])('la salida falla y sigue dentro: recupera los avisos sin esperar al sondeo, %s', async (_caso, otra) => {
    const una = await abrirPestana()
    if (otra) await abrirPestana()
    const terminar = await pulsarSalir(una)
    // Un sondeo a mitad deja el estado como estaba.
    await mirar()
    if (otra) una.cerrar()
    await terminar('error')
    expect(suena()).toBe('a')
  })

  it('la misma cuenta vuelve a entrar enseguida: es otra sesión y recibe sus avisos ya', async () => {
    const una = await abrirPestana()
    const terminar = await pulsarSalir(una)
    await terminar('ok')
    sesion = { user: { id: 'a' }, access_token: token('a', 's2') }
    una.cuenta('a')
    await reposar()
    expect(suena()).toBe('a')
  })

  it('entra otra cuenta: recibe los suyos (control)', async () => {
    const una = await abrirPestana()
    const terminar = await pulsarSalir(una)
    await terminar('ok')
    sesion = { user: { id: 'b' }, access_token: token('b', 's3') }
    una.cuenta('b')
    await reposar()
    expect(suena()).toBe('b')
  })

  it('la pestaña que cerraba murió sin terminar: pasado un minuto, otra recupera los avisos', async () => {
    const una = await abrirPestana()
    await abrirPestana()
    await pulsarSalir(una)
    una.cerrar()
    await mirar()
    expect(suena()).toBeNull()
    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ahora + 61_000)
    await mirar()
    expect(suena()).toBe('a')
  })
})
