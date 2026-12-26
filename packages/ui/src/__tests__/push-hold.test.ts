import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * El freno del push durante el cierre de sesión (D-R2-5). Los recorridos con pantallas están en cada web; aquí, lo que
 * decide el módulo. El entorno es node: los globals del navegador se montan a mano, como en `push.test.ts`.
 */

const guardado = new Map<string, string>()
let lleno = false
const token = (login: string) => `x.${btoa(JSON.stringify({ session_id: login }))}.x`
const sesion = (id: string, login = 's1') => ({ user: { id }, access_token: token(login) })
let dentro: ReturnType<typeof sesion> | null = null
const leer = async () => dentro
const suscripcion = { unsubscribe: vi.fn(async () => true) }

type Freno = typeof import('../push-hold')
/** Una pestaña nueva: otra memoria sobre el mismo `localStorage`. */
async function abrir(): Promise<Freno> {
  vi.resetModules()
  return import('../push-hold')
}
const reposar = () => new Promise((r) => setTimeout(r, 0))
const alCabo = (ms: number) => {
  const ahora = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => ahora + ms)
}

beforeEach(() => {
  guardado.clear()
  lleno = false
  dentro = sesion('a')
  suscripcion.unsubscribe.mockClear()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => guardado.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (lleno) throw new Error('QuotaExceededError')
      guardado.set(k, v)
    },
    removeItem: (k: string) => void guardado.delete(k),
  })
  const ventana = Object.assign(new EventTarget(), {
    PushManager: class {},
    Notification: class {},
  })
  vi.stubGlobal('window', ventana)
  vi.stubGlobal('Notification', class {})
  vi.stubGlobal('PushManager', class {})
  const reg = { pushManager: { getSubscription: async () => suscripcion } }
  vi.stubGlobal('navigator', { serviceWorker: { ready: Promise.resolve(reg) } })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a quién frena', () => {
  it('desde el toque, a esa cuenta y en cualquier pestaña; a otra, no', async () => {
    const una = await abrir()
    const otra = await abrir()
    una.holdPush('a', leer, () => true)
    expect(otra.isPushHeld(sesion('a'))).toBe(true)
    expect(otra.isPushHeld(sesion('b'))).toBe(false)
  })

  it('a ese inicio de sesión: si la misma persona vuelve a entrar, no', async () => {
    const f = await abrir()
    f.holdPush('a', leer, () => true)
    await reposar()
    expect(f.isPushHeld(sesion('a', 's1'))).toBe(true)
    expect(f.isPushHeld(sesion('a', 's2'))).toBe(false)
  })

  it('un minuto como mucho, también si el reloj se atrasó', async () => {
    const f = await abrir()
    f.holdPush('a', leer, () => true)
    for (const [salto, frena] of [
      [59_000, true],
      [61_000, false],
      [-61_000, false],
    ] as const) {
      alCabo(salto)
      expect(f.isPushHeld(sesion('a'))).toBe(frena)
      vi.restoreAllMocks()
    }
  })

  it('el teléfono está lleno: vale en esta pestaña, y se suelta igual', async () => {
    const f = await abrir()
    lleno = true
    const freno = f.holdPush('a', leer, () => true)
    expect(f.isPushHeld(sesion('a'))).toBe(true)
    freno.release()
    expect(f.isPushHeld(sesion('a'))).toBe(false)
  })
})

it('la salida que falla en una pestaña no suelta el freno de la otra, que sigue saliendo', async () => {
  const una = await abrir()
  const otra = await abrir()
  const primera = una.holdPush('a', leer, () => true)
  await reposar()
  const segunda = otra.holdPush('a', leer, () => true)
  await reposar()
  primera.release()
  expect(una.isPushHeld(sesion('a'))).toBe(true)
  segunda.release()
  expect(una.isPushHeld(sesion('a'))).toBe(false)
})

it('un cierre lento que termina renueva el freno: otra pestaña pudo leer la sesión antes y enviar después', async () => {
  const f = await abrir()
  const freno = f.holdPush('a', leer, () => true)
  await reposar()
  alCabo(50_000)
  dentro = null
  freno.signedOut()
  alCabo(30_000)
  expect(f.isPushHeld(sesion('a'))).toBe(true)
})

describe('al salir se suelta la suscripción del navegador', () => {
  it.each([
    ['no queda nadie dentro', null, true, 1],
    ['la sesión que se va aún se lee', sesion('a'), true, 1],
    ['ya entró otra cuenta', sesion('b', 's2'), true, 0],
    ['la misma persona ya volvió a entrar', sesion('a', 's2'), true, 0],
    ['la app ya sabe que es de otra, y la sesión aún no se lee', null, false, 0],
  ])('%s', async (_caso, despues, esMia, bajas) => {
    const f = await abrir()
    const freno = f.holdPush('a', leer, () => esMia)
    await reposar()
    dentro = despues
    freno.signedOut()
    await reposar()
    await reposar()
    expect(suscripcion.unsubscribe).toHaveBeenCalledTimes(bajas)
  })
})
