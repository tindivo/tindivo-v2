import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Las dos guardas del caché del detalle, cada una por separado (revisión ajena del lote D, punto 4):
 *
 * - la ÉPOCA de la entrada: solo la reutiliza la sesión con que salió la lectura;
 * - el VACIADO al cambiar de sesión: lo de la sesión anterior no se queda en memoria.
 *
 * En la app las dos se disparan juntas (`bindSessionOwner` sube la época y avisa a la vez), así que aquí se simula
 * `session-scope` para mover cada una sola. Cada prueba cae si se quita su guarda aunque la otra siga.
 */

let epoch = 1
const listeners = new Set<() => void>()
vi.mock('@/lib/session-scope', () => ({
  sessionEpoch: () => epoch,
  subscribeSessionScope: (l: () => void) => {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  markReadEpoch: <T>(v: T) => v,
}))

const get = vi.fn(async (_path: string) => ({ data: { order: { id: 'o1' } } }))
vi.mock('@/lib/api', () => ({ api: { get: (path: string) => get(path) } }))

const { fetchOrderDetail, invalidateOrderDetail } = await import('../detail-cache')

beforeEach(() => {
  get.mockClear()
  invalidateOrderDetail('o1')
})

describe('caché del detalle · cada guarda sola', () => {
  it('solo la época: sube sin que nadie vacíe el caché y la entrada de antes no se reutiliza', async () => {
    await fetchOrderDetail('o1')
    epoch++
    await fetchOrderDetail('o1')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('solo el vaciado: avisa el cambio de sesión con la misma época y la entrada de antes no se reutiliza', async () => {
    await fetchOrderDetail('o1')
    for (const l of listeners) l()
    await fetchOrderDetail('o1')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('sin cambio de sesión se reutiliza (control)', async () => {
    await fetchOrderDetail('o1')
    await fetchOrderDetail('o1')
    expect(get).toHaveBeenCalledTimes(1)
  })
})
