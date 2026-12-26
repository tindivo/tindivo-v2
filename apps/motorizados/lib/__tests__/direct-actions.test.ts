// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** El registro de lo que viaja y lo ya hecho con cada pedido (D-R2-3). Las secuencias, en `soltar-tardio.test.ts`. */

const PREFIX = 'tindivo.drv.direct.v1:'
const HORA = 60 * 60_000
type Registro = typeof import('../direct-actions')
/** Una pestaña nueva: otra memoria sobre el mismo `localStorage`. */
async function abrir(): Promise<Registro> {
  vi.resetModules()
  return import('../direct-actions')
}
const alCabo = (ms: number) => {
  const ahora = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => ahora + ms)
}
const llegue = { key: 'k', orderId: 'order-1', action: 'arrived', ts: 20 }
const soltar = { ownerId: 'driver-a', orderId: 'order-1', ts: 10 }
const sinEscribir = () =>
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('lleno', 'QuotaExceededError')
  })

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('lo guardado', () => {
  it('ni el pago, ni el importe, ni la ubicación: solo lo que ordena', async () => {
    const r = await abrir()
    const entrega = {
      ...llegue,
      action: 'deliver',
      ownerId: 'driver-a',
      shortId: 'ABCD2345',
      params: { cashAmount: 43.5, lat: -9.1 },
    }
    r.startDirect(entrega)
    r.directDone(entrega)
    const guardado = JSON.parse(localStorage.getItem(`${PREFIX}k`) ?? '{}')
    expect(Object.keys(guardado).sort()).toEqual(
      ['action', 'at', 'done', 'key', 'orderId', 'ownerId', 'ts'].sort(),
    )
  })

  it.each([
    ['no es JSON', '{roto'],
    ['vacía', 'null'],
    ['sin sitio', JSON.stringify({ key: 'mala', orderId: 'order-1', at: Date.now() })],
    ['sin hora', JSON.stringify({ key: 'mala', orderId: 'order-1', ts: 99 })],
    ['con otra clave', JSON.stringify({ key: 'x', orderId: 'order-1', ts: 99, at: Date.now() })],
  ])('una entrada ilegible (%s) se borra y no tapa las demás', async (_caso, texto) => {
    localStorage.setItem(`${PREFIX}mala`, texto)
    const r = await abrir()
    r.directDone({ ...llegue, ownerId: 'driver-a' })
    expect(r.doneAfter(soltar)).toHaveLength(1)
    expect(r.lastDirectPlace()).toBe(20)
    expect(localStorage.getItem(`${PREFIX}mala`)).toBeNull()
  })

  it('lo hecho dura un día y se limpia al tocar otra cosa, también si el reloj se atrasó', async () => {
    for (const salto of [25 * HORA, -25 * HORA]) {
      const r = await abrir()
      r.directDone({ ...llegue, ownerId: 'driver-a' })
      alCabo(salto)
      r.startDirect({ ...llegue, key: 'otra', orderId: 'order-2' })
      expect(r.doneAfter(soltar)).toEqual([])
      expect(localStorage.getItem(`${PREFIX}k`)).toBeNull()
      vi.restoreAllMocks()
      localStorage.clear()
    }
    const r = await abrir()
    r.directDone({ ...llegue, ownerId: 'driver-a' })
    alCabo(23 * HORA)
    r.startDirect({ ...llegue, key: 'otra', orderId: 'order-2' })
    expect(r.doneAfter(soltar)).toHaveLength(1)
  })

  it('el teléfono está lleno: vale en esta pestaña', async () => {
    const r = await abrir()
    sinEscribir()
    r.startDirect(llegue)
    expect(r.isDirectInFlight('order-1')).toBe(true)
    r.directDone({ ...llegue, ownerId: 'driver-a' })
    r.endDirect('k')
    expect(r.isDirectInFlight('order-1')).toBe(false)
    expect(r.doneAfter(soltar)).toHaveLength(1)
  })
})

it('lo que viaja deja de contar a los 45 s, también si el reloj se atrasó', async () => {
  const r = await abrir()
  r.startDirect(llegue)
  for (const [salto, viaja] of [
    [44_000, true],
    [46_000, false],
    [-46_000, false],
  ] as const) {
    alCabo(salto)
    expect(r.isDirectInFlight('order-1')).toBe(viaja)
    vi.restoreAllMocks()
  }
  expect(r.isDirectInFlight('order-1', 'k')).toBe(false)
  expect(r.isDirectInFlight('order-2')).toBe(false)
})

it('lo que hizo otra cuenta con ese pedido no cuenta para esta', async () => {
  const r = await abrir()
  r.directDone({ ...llegue, ownerId: 'driver-b' })
  expect(r.doneAfter(soltar)).toEqual([])
  expect(r.doneAfter({ ...soltar, ownerId: 'driver-b' })).toHaveLength(1)
})
