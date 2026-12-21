import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * El detalle guardado de un pedido es de la sesión que lo leyó (D-005, lote D, R2 de la versión final). Antes se
 * guardaba solo por pedido: si A lo leía y entraba B en el mismo teléfono, durante 15 s B recibía el detalle de A
 * (teléfono y dirección del cliente) de un pedido que quizá no es suyo, sin preguntar al servidor.
 */

type Pendiente = { resolve: (v: unknown) => void }
let pendientes: Pendiente[] = []
const get = vi.fn(
  (_path: string) =>
    new Promise((resolve) => {
      pendientes.push({ resolve })
    }),
)
vi.mock('@/lib/api', () => ({ api: { get: (path: string) => get(path) } }))

const { bindSessionOwner } = await import('@/lib/session-scope')
const { fetchOrderDetail, invalidateOrderDetail } = await import('../detail-cache')

const detalleDe = (quien: string) => ({ data: { order: { id: 'o1', customerPhone: quien } } })

function entra(id: string | null) {
  bindSessionOwner(null)
  if (id) bindSessionOwner(id)
}

beforeEach(() => {
  pendientes = []
  get.mockClear()
  entra(null)
  invalidateOrderDetail('o1')
})

describe('el detalle guardado no pasa a otra cuenta', () => {
  it('A lee el detalle, entra B y pide el mismo pedido: B no recibe el de A y se pide al servidor', async () => {
    entra('driver-a')
    const deA = fetchOrderDetail('o1')
    pendientes[0]?.resolve(detalleDe('telefono-de-a'))
    expect((await deA).order).toEqual({ id: 'o1', customerPhone: 'telefono-de-a' })

    entra('driver-b')
    const deB = fetchOrderDetail('o1')
    expect(get).toHaveBeenCalledTimes(2)
    pendientes[1]?.resolve(detalleDe('telefono-de-b'))
    expect((await deB).order).toEqual({ id: 'o1', customerPhone: 'telefono-de-b' })
  })

  it('una lectura que salió con A y responde ya con B no se guarda ni se comparte', async () => {
    entra('driver-a')
    const deA = fetchOrderDetail('o1')

    entra('driver-b')
    pendientes[0]?.resolve(detalleDe('telefono-de-a'))
    await deA

    void fetchOrderDetail('o1')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('A sale y vuelve a entrar (otra época): tampoco reutiliza lo leído en la sesión anterior', async () => {
    entra('driver-a')
    const antes = fetchOrderDetail('o1')
    pendientes[0]?.resolve(detalleDe('telefono-de-a'))
    await antes

    entra('driver-a')
    void fetchOrderDetail('o1')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('en la misma sesión se reutiliza lo reciente (control)', async () => {
    entra('driver-a')
    const primero = fetchOrderDetail('o1')
    pendientes[0]?.resolve(detalleDe('telefono-de-a'))
    await primero

    await expect(fetchOrderDetail('o1')).resolves.toEqual(detalleDe('telefono-de-a').data)
    expect(get).toHaveBeenCalledTimes(1)
  })
})
