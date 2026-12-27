// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-005, R3: los pasos de Tindivo Entregas no pasan por `postTransition`, pero tienen el mismo riesgo. `sendStep`
 * firmaba con la sesión que hubiera AL ENVIAR, leída de forma asíncrona dentro del cliente HTTP: si A tocaba
 * «Aceptar» y entraba B mientras tanto, el paso salía a nombre de B, que se quedaba con la entrega.
 *
 * Ahora la identidad y la época se fijan al tocar. Si cambian antes del envío, el paso es `stale` y no sale nada. Si
 * cambian mientras el servidor contesta, también es `stale`: ni el éxito ni el error de A se le muestran a B.
 *
 * Corren `courier-steps.ts` y `api.ts` reales; se simulan `fetch` y la sesión de Supabase.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
const leerSesion = async () => ({ data: { session: sesionActual } })
let getSession: () => Promise<{ data: { session: Sesion } }> = leerSesion
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({ auth: { getSession: () => getSession() } }),
}))

const enviadas: { url: string; auth: string | null }[] = []
const cuerpos: unknown[] = []
const C1 = { id: 'c1', acceptedAt: '2026-12-26T20:15:30.123456+00:00' }
let responder: () => Promise<Response> = async () => new Response('{"data":{}}')
vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
  enviadas.push({ url, auth: new Headers(init.headers).get('authorization') })
  cuerpos.push(JSON.parse(String(init.body)))
  return responder()
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { sendStep } = await import('../courier-steps')

function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}

const rechazo = () =>
  new Response(
    JSON.stringify({
      type: 'about:blank',
      title: 'conflict',
      status: 409,
      code: 'conflict',
      detail: 'Ya la aceptó otro',
    }),
    { status: 409 },
  )

beforeEach(() => {
  enviadas.length = 0
  cuerpos.length = 0
  getSession = leerSesion
  responder = async () => new Response('{"data":{}}')
  sesionActual = null
  resetSessionScopeForTests()
})
afterEach(() => {
  resetSessionScopeForTests()
})

describe('D-005 · un paso de Entregas no sale a nombre de otra cuenta', () => {
  it('A acepta y entra B mientras se lee la sesión: «stale» y no sale nada', async () => {
    entra('driver-a')
    let soltar: () => void = () => {}
    getSession = () =>
      new Promise((r) => {
        soltar = () => r({ data: { session: sesionActual } })
      })

    const paso = sendStep(C1, { step: 'accept' })
    entra('driver-b')
    soltar()

    expect(await paso).toBe('stale')
    expect(enviadas).toEqual([])
  })

  it('al tocar, la sesión de Supabase ya es B aunque el dueño resuelto siga siendo A: no sale nada', async () => {
    entra('driver-a')
    sesionActual = { user: { id: 'driver-b' }, access_token: 'tok-driver-b' }

    expect(await sendStep(C1, { step: 'accept' })).toBe('stale')
    expect(enviadas).toEqual([])
  })

  it.each([
    ['responde bien', async () => new Response('{"data":{}}')],
    ['lo rechaza (409)', async () => rechazo()],
  ] as const)('A acepta, entra B mientras el servidor contesta y %s: «stale», sin lanzar el error de A', async (_caso, respuesta) => {
    entra('driver-a')
    let soltar: () => void = () => {}
    responder = () =>
      new Promise((r) => {
        soltar = () => void respuesta().then(r)
      })

    const paso = sendStep(C1, { step: 'accept' })
    await vi.waitFor(() => expect(enviadas).toHaveLength(1))
    expect(enviadas[0]?.auth).toBe('Bearer tok-driver-a')
    entra('driver-b')
    soltar()

    expect(await paso).toBe('stale')
  })

  it('con la misma sesión sale con el token de A y devuelve «ok»; un rechazo se lanza (control)', async () => {
    entra('driver-a')
    expect(await sendStep(C1, { step: 'accept' })).toBe('ok')
    expect(enviadas).toEqual([
      {
        url: expect.stringContaining('/driver/courier-orders/c1/step'),
        auth: 'Bearer tok-driver-a',
      },
    ])

    responder = async () => rechazo()
    await expect(sendStep(C1, { step: 'accept' })).rejects.toMatchObject({ status: 409 })
  })
})

describe('0313 · cada paso dice qué viaje veía', () => {
  it.each([
    { step: 'release' },
    { step: 'fail', failReason: 'other' },
    { step: 'pick_up', paymentMethod: 'cash' },
    { step: 'deliver' },
  ] as const)('«$step» lleva el acceptedAt tal cual llegó', async (paso) => {
    entra('driver-a')
    expect(await sendStep(C1, paso)).toBe('ok')
    expect(cuerpos).toEqual([{ ...paso, expectedAcceptedAt: C1.acceptedAt }])
  })

  it('«Aceptar» no lo lleva: todavía no hay viaje', async () => {
    entra('driver-a')
    await sendStep(C1, { step: 'accept' })
    expect(cuerpos).toEqual([{ step: 'accept' }])
  })
})
