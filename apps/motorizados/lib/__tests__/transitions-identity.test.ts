// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-005 (R2 de la versión final, lote D): de quién es una transición se decide AL INICIARLA, y el token con que se
 * envía sale de la misma lectura de sesión que ese dueño.
 *
 * - A inicia una transición, entra B mientras la petición espera, y falla por red: antes se encolaba a nombre de B
 *   (se consultaba el dueño vigente después del fallo) y B podía reenviarla y ver el aviso con el pedido de A.
 * - En el reenvío, el token se pedía DESPUÉS de comprobar el dueño: si la cuenta cambiaba durante esa lectura
 *   asíncrona, lo de A salía firmado por B.
 *
 * Aquí no se sustituye el cliente HTTP: corre el `api.ts` real y se mira la cabecera `authorization` de cada `fetch`.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
const leerSesion = async () => ({ data: { session: sesionActual } })
let getSession: () => Promise<{ data: { session: Sesion } }> = leerSesion
vi.mock('../supabase/client', () => ({
  getSupabaseBrowser: () => ({ auth: { getSession: () => getSession() } }),
}))

type Enviada = { url: string; auth: string | null; key: string | null; body: unknown }
const enviadas: Enviada[] = []
let responder: (url: string) => Promise<Response> = async () => new Response('{"data":{}}')
vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
  const h = new Headers(init.headers)
  enviadas.push({
    url,
    auth: h.get('authorization'),
    key: h.get('idempotency-key'),
    body: init.body ? JSON.parse(String(init.body)) : null,
  })
  return responder(url)
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('../session-scope')
const { captureTouch, flushQueue, postTransition } = await import('../transitions')
const { getOptimistic, peekAll, queueSize } = await import('../offline-queue')

function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(null)
  bindSessionOwner(id)
}
const sinRed = () => Promise.reject(new TypeError('Failed to fetch'))
/** Una lectura de sesión que se queda en vuelo hasta `soltar()`, y entonces devuelve la sesión DE ESE MOMENTO. */
function lecturaDiferida() {
  let soltar: () => void = () => {}
  let pedida = false
  getSession = () => {
    pedida = true
    return new Promise((r) => {
      soltar = () => r({ data: { session: sesionActual } })
    })
  }
  return { soltar: () => soltar(), pedida: () => pedida }
}

beforeEach(() => {
  localStorage.clear()
  enviadas.length = 0
  getSession = leerSesion
  responder = async () => new Response('{"data":{}}')
  sesionActual = null
  resetSessionScopeForTests()
})
afterEach(() => {
  resetSessionScopeForTests()
})

describe('D-005 · el dueño y el token se fijan al iniciar', () => {
  it('A inicia una petición diferida, entra B y falla por red: el elemento es de A, nunca de B', async () => {
    entra('driver-a')
    let fallar: () => void = () => {}
    responder = () =>
      new Promise((_, rej) => {
        fallar = () => rej(new TypeError('Failed to fetch'))
      })

    const resultado = postTransition('order-a', 'pickup', {}, { shortId: 'ABCD2345' })
    await vi.waitFor(() => expect(enviadas).toHaveLength(1))
    expect(enviadas[0]?.auth).toBe('Bearer tok-driver-a')

    entra('driver-b')
    fallar()
    // La sesión ya es otra: quien llama no pinta nada (`stale`), pero lo encolado es de A.
    expect(await resultado).toBe('stale')

    expect(peekAll()).toEqual([
      expect.objectContaining({ orderId: 'order-a', ownerId: 'driver-a' }),
    ])
    expect(peekAll().some((i) => i.ownerId === 'driver-b')).toBe(false)
    // B no la cuenta ni ve su optimista.
    expect(queueSize()).toBe(0)
    expect(getOptimistic()).toEqual({})
  })

  it('la cuenta cambia mientras se lee la sesión al iniciar: no sale nada firmado por B ni se encola', async () => {
    entra('driver-a')
    const lectura = lecturaDiferida()

    const resultado = postTransition('order-a', 'pickup', {})
    await vi.waitFor(() => expect(lectura.pedida()).toBe(true))
    entra('driver-b')
    lectura.soltar()

    // «stale»: la sesión ya es otra, quien llama no pinta nada.
    expect(await resultado).toBe('stale')
    expect(enviadas).toEqual([])
    expect(peekAll()).toEqual([])
  })

  it('al iniciar, la sesión de Supabase ya es B aunque el dueño resuelto siga siendo A: no se firma nada por B', async () => {
    entra('driver-a')
    // Sin `bindSessionOwner`: solo la lectura de la sesión dice B.
    sesionActual = { user: { id: 'driver-b' }, access_token: 'tok-driver-b' }

    expect(await postTransition('order-a', 'pickup', {})).toBe('stale')
    expect(enviadas).toEqual([])
    expect(peekAll()).toEqual([])
  })

  it.each([
    ['responde bien', async (): Promise<Response> => new Response('{"data":{}}')],
    ['falla por red', (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)('A envía, entra B directamente (sin pasar por «sin sesión») y la petición %s: postTransition lo señala y lo encolado sigue siendo de A', async (_caso, respuesta) => {
    entra('driver-a')
    let soltar: () => void = () => {}
    responder = () =>
      new Promise<Response>((res, rej) => {
        soltar = () => {
          respuesta().then(res, rej)
        }
      })

    const resultado = postTransition('order-a', 'deliver', { paymentReal: 'paid_cash' })
    await vi.waitFor(() => expect(enviadas).toHaveLength(1))
    sesionActual = { user: { id: 'driver-b' }, access_token: 'tok-driver-b' }
    bindSessionOwner('driver-b')
    soltar()

    expect(await resultado).toBe('stale')
    expect(peekAll().every((i) => i.ownerId === 'driver-a')).toBe(true)
  })

  it('sin señal y sin sesión legible (token vencido): se encola a nombre de quien tocó, sin firmar por nadie más', async () => {
    entra('driver-a')
    sesionActual = null
    responder = sinRed

    expect(await postTransition('order-a', 'pickup', {})).toBe('queued')

    expect(enviadas).toEqual([expect.objectContaining({ auth: null })])
    expect(peekAll()).toEqual([expect.objectContaining({ ownerId: 'driver-a' })])
  })

  it('reenvío: la cuenta cambia durante la obtención asíncrona del token: lo de A no sale con el token de B', async () => {
    entra('driver-a')
    responder = sinRed
    expect(await postTransition('order-a', 'deliver', { paymentReal: 'paid_cash' })).toBe('queued')
    enviadas.length = 0
    responder = async () => new Response('{"data":{}}')

    const lectura = lecturaDiferida()
    const vaciado = flushQueue()
    await vi.waitFor(() => expect(lectura.pedida()).toBe(true))
    entra('driver-b')
    lectura.soltar()
    await vaciado

    expect(enviadas.filter((e) => e.auth === 'Bearer tok-driver-b')).toEqual([])
    expect(enviadas).toEqual([])
    expect(peekAll()).toEqual([expect.objectContaining({ ownerId: 'driver-a' })])
  })

  it('reenvío: la sesión de Supabase ya es B aunque el dueño resuelto siga siendo A: lo de A no sale con el token de B', async () => {
    entra('driver-a')
    responder = sinRed
    await postTransition('order-a', 'pickup', {})
    enviadas.length = 0
    responder = async () => new Response('{"data":{}}')
    // Sin `bindSessionOwner`: solo la lectura de la sesión dice B.
    sesionActual = { user: { id: 'driver-b' }, access_token: 'tok-driver-b' }

    await flushQueue()

    expect(enviadas).toEqual([])
    expect(peekAll()).toEqual([expect.objectContaining({ ownerId: 'driver-a' })])
  })

  it('reenvío con la sesión del dueño: sale con SU token y con la clave original (control)', async () => {
    entra('driver-a')
    responder = sinRed
    await postTransition('order-a', 'pickup', {})
    const key = peekAll()[0]?.key
    enviadas.length = 0
    responder = async () => new Response('{"data":{}}')

    await flushQueue()

    expect(enviadas).toEqual([
      expect.objectContaining({ auth: 'Bearer tok-driver-a', key, body: { action: 'pickup' } }),
    ])
    expect(peekAll()).toEqual([])
  })
})

/** Un rechazo del servidor (Problem Details) con importes del pedido en el texto. */
const rechazo = () =>
  new Response(
    JSON.stringify({
      type: 'about:blank',
      title: 'invalid_state_transition',
      status: 409,
      code: 'invalid_state_transition',
      detail: 'No puedes cobrar S/ 25.00 en este pedido',
    }),
    { status: 409 },
  )

describe('revisión ajena, segunda pasada, punto 3 · ramas de «stale» sin prueba', () => {
  it('el servidor rechaza (4xx) con B ya dentro: devuelve «stale» en vez de lanzar el error de A', async () => {
    entra('driver-a')
    let soltar: () => void = () => {}
    responder = () =>
      new Promise<Response>((res) => {
        soltar = () => res(rechazo())
      })

    const resultado = postTransition('order-a', 'pickup', {})
    await vi.waitFor(() => expect(enviadas).toHaveLength(1))
    entra('driver-b')
    soltar()

    expect(await resultado).toBe('stale')
    expect(peekAll()).toEqual([])
  })

  it('el mismo rechazo sin cambio de sesión sí se lanza (control)', async () => {
    entra('driver-a')
    responder = async () => rechazo()
    await expect(postTransition('order-a', 'pickup', {})).rejects.toMatchObject({ status: 409 })
  })

  it('«Tomar» (no se encola) falla por red con B ya dentro: «stale», ni error ni cola', async () => {
    entra('driver-a')
    let fallar: () => void = () => {}
    responder = () =>
      new Promise<Response>((_, rej) => {
        fallar = () => rej(new TypeError('Failed to fetch'))
      })

    const resultado = postTransition('order-a', 'take', {})
    await vi.waitFor(() => expect(enviadas).toHaveLength(1))
    entra('driver-b')
    fallar()

    expect(await resultado).toBe('stale')
    expect(peekAll()).toEqual([])
  })

  it('sin dueño (sin sesión al tocar) falla por red y luego entra B: «stale», ni error ni cola a nombre de nadie', async () => {
    let fallar: () => void = () => {}
    responder = () =>
      new Promise<Response>((_, rej) => {
        fallar = () => rej(new TypeError('Failed to fetch'))
      })

    const resultado = postTransition('order-a', 'pickup', {})
    await vi.waitFor(() => expect(enviadas).toHaveLength(1))
    expect(enviadas[0]?.auth).toBeNull()
    entra('driver-b')
    fallar()

    expect(await resultado).toBe('stale')
    expect(peekAll()).toEqual([])
  })

  it('sin dueño y sin cambio de sesión, el fallo de red se lanza (control)', async () => {
    responder = sinRed
    await expect(postTransition('order-a', 'pickup', {})).rejects.toBeInstanceOf(TypeError)
    expect(peekAll()).toEqual([])
  })
})

describe('D-005, R3 · la identidad se fija al tocar, antes del primer await', () => {
  it.each([
    ['responde bien', async (): Promise<Response> => new Response('{"data":{}}')],
    ['sin red', sinRed],
  ] as const)('A toca, entra B antes del envío (%s): «stale», sin POST y sin cola', async (_caso, respuesta) => {
    entra('driver-a')
    responder = respuesta
    const toque = captureTouch()
    entra('driver-b')

    expect(await postTransition('order-a', 'arrived_customer', { lat: 1 }, { touch: toque })).toBe(
      'stale',
    )
    expect(enviadas).toEqual([])
    expect(peekAll()).toEqual([])
  })

  it('A toca, sale y vuelve a entrar A antes del envío: también «stale» (otra época)', async () => {
    entra('driver-a')
    const toque = captureTouch()
    entra('driver-a')

    expect(await postTransition('order-a', 'pickup', {}, { touch: toque })).toBe('stale')
    expect(enviadas).toEqual([])
  })

  it('con la misma sesión, la identidad del toque firma con A (control)', async () => {
    entra('driver-a')
    const toque = captureTouch()

    expect(await postTransition('order-a', 'pickup', {}, { touch: toque })).toBe('ok')
    expect(enviadas).toEqual([expect.objectContaining({ auth: 'Bearer tok-driver-a' })])
  })
})
