// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  entra,
  guardada,
  montarNavegador,
  pausa,
  red,
  reposar,
  sinSesion,
  suena,
  suscribir,
} from './navegador'

/**
 * D-R2-5 en la web del cliente: mientras «Cerrar sesión» espera al servidor, la baja de los avisos ya se hizo y la sesión
 * sigue viva. Ninguna pestaña puede volver a dar de alta los de quien se va; si la salida falla, se recuperan.
 */

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'AAAA'
})
/** `@supabase/ssr` guarda un cliente por página: sin esto, todas las pestañas usarían el de la primera. */
vi.mock('@supabase/ssr', async (importOriginal) => {
  const real = await importOriginal<typeof import('@supabase/ssr')>()
  const build = real.createBrowserClient as (url: string, key: string, options: object) => unknown
  return {
    ...real,
    createBrowserClient: (url: string, key: string, options: object) =>
      build(url, key, { ...options, isSingleton: false }),
  }
})

let cerrar: Array<() => void> = []
async function abrirPestana() {
  vi.resetModules()
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { PushManager } = await import('@/components/push-manager')
  const salidas = await import('../sign-out')
  const { pedirPermiso } = await import('../push')
  const raiz = createRoot(document.createElement('div'))
  await act(async () => {
    raiz.render(createElement(PushManager))
    await reposar()
  })
  cerrar.push(() => act(() => raiz.unmount()))
  return { ...salidas, pedirPermiso }
}
/** Volver a mirar la web: lo que hacen todas las pestañas cada poco. */
async function mirar() {
  document.dispatchEvent(new Event('visibilitychange'))
  await reposar()
}
const altas = () => red.llegaron.filter((l) => l.includes('POST /push/subscriptions'))

beforeEach(() => {
  montarNavegador()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  for (const c of cerrar) c()
  cerrar = []
  await reposar()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe.each([
  ['este dispositivo', 'signOutDevice'],
  ['todos los dispositivos', 'signOutEverywhereDevice'],
] as const)('cerrar en %s', (_n, salida) => {
  /** A con avisos y dos pestañas; en la primera pulsa salir, y el servidor aún no contesta. */
  async function saliendo() {
    entra('cliente-a')
    const una = await abrirPestana()
    await abrirPestana()
    expect(suena()).toBe('cliente-a')
    const servidor = pausa<Response>()
    red.responde = { '/logout': () => servidor.espera }
    const antes = altas().length
    const fin = una[salida]()
    await vi.waitFor(() => expect(red.llegaron.some((l) => l.includes('/logout'))).toBe(true))
    await reposar()
    return { una, fin, servidor, nuevas: () => altas().length - antes }
  }

  it('ni esta pestaña ni la otra reponen los avisos mientras se cierra, ni después', async () => {
    const { fin, servidor, nuevas } = await saliendo()
    await mirar()
    await mirar()
    expect([suena(), nuevas()]).toEqual([null, 0])
    servidor.soltar(new Response(null, { status: 204 }))
    expect(await fin).toBe('ok')
    await mirar()
    expect([suena(), red.viva, guardada(), nuevas()]).toEqual([null, null, null, 0])
  })

  it('el servidor falla: sigue dentro y recupera los avisos sin esperar a nada', async () => {
    const { fin, servidor } = await saliendo()
    servidor.soltar(new Response('caído', { status: 503 }))
    expect(await fin).toBe('error')
    await vi.waitFor(() => expect(suena()).toBe('cliente-a'))
    expect(guardada()).toBe('cliente-a')
  })

  it('entra otra cuenta mientras se cierra: los avisos de la nueva no se tocan', async () => {
    const { fin, servidor } = await saliendo()
    entra('cliente-b')
    await mirar()
    await vi.waitFor(() => expect(suena()).toBe('cliente-b'))
    servidor.soltar(new Response(null, { status: 204 }))
    expect(await fin).toBe('stale')
    await mirar()
    expect([suena(), guardada()]).toEqual(['cliente-b', 'cliente-b'])
  })

  it('una suscripción repuesta por una versión anterior se suelta al salir', async () => {
    const { fin, servidor } = await saliendo()
    suscribir()
    servidor.soltar(new Response(null, { status: 204 }))
    expect(await fin).toBe('ok')
    await vi.waitFor(() => expect(red.viva).toBeNull())
  })

  it('vuelve a entrar la misma persona enseguida: sus avisos vuelven', async () => {
    const { fin, servidor } = await saliendo()
    servidor.soltar(new Response(null, { status: 204 }))
    await fin
    await reposar()
    entra('cliente-a')
    await mirar()
    await vi.waitFor(() => expect(suena()).toBe('cliente-a'))
  })

  it('el servidor contesta pasado el plazo y sí la cerró: los avisos recuperados se sueltan', async () => {
    entra('cliente-a')
    const una = await abrirPestana()
    const servidor = pausa<Response>()
    red.responde = { '/logout': () => servidor.espera }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const fin = una[salida]()
    await vi.advanceTimersByTimeAsync(30_500)
    expect(await fin).toBe('error')
    vi.useRealTimers()
    // Lo que la otra pestaña pudo reponer mientras tanto.
    suscribir()
    servidor.soltar(new Response(null, { status: 204 }))
    await vi.waitFor(() => expect([guardada(), red.viva]).toEqual([null, null]))
  })
})

it('tocar «Activar avisos» en otra pestaña mientras se cierra tampoco los da de alta', async () => {
  entra('cliente-a')
  const una = await abrirPestana()
  const otra = await abrirPestana()
  const servidor = pausa<Response>()
  red.responde = { '/logout': () => servidor.espera }
  const fin = una.signOutDevice()
  await vi.waitFor(() => expect(red.llegaron.some((l) => l.includes('/logout'))).toBe(true))
  await otra.pedirPermiso()
  expect(suena()).toBeNull()
  servidor.soltar(new Response(null, { status: 204 }))
  await fin
  await vi.waitFor(() => expect(red.viva).toBeNull())
})

it('B entra mientras se pregunta por la suscripción de A: no se le quita la suya', async () => {
  entra('cliente-a')
  await abrirPestana()
  const pregunta = pausa<Response>()
  red.responde = { '/push/subscriptions/me': () => pregunta.espera }
  await mirar()
  entra('cliente-b')
  const sub = red.viva
  if (sub) red.filas.set(sub.endpoint, 'cliente-b')
  red.responde = {}
  pregunta.soltar(Response.json({ data: { owned: false, exists: true } }))
  await reposar()
  expect(red.viva).toBe(sub)
  expect(suena()).toBe('cliente-b')
})

it('un invitado: activar avisos se envía sin cuenta, como siempre (control)', async () => {
  sinSesion()
  const p = await abrirPestana()
  await mirar()
  expect(altas()).toEqual([])
  expect(await p.pedirPermiso()).toBe('denied')
  expect(altas()).toEqual(['nadie POST /push/subscriptions'])
})
