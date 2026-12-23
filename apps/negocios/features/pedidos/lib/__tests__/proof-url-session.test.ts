import { beforeEach, expect, it, vi } from 'vitest'
import { bindSessionOwner, endSession } from '@/lib/session-scope'
import { getProofUrl } from '../proof-url'

/**
 * CAX-D-010: la URL firmada abre el comprobante de pago de un cliente a quien la tenga. La que pidió A no le sirve a B
 * sin que el servidor vuelva a autorizar, y la que llega tarde no vuelve a llenar el caché.
 */

type Respuesta = { data: { url: string | null } }
const { get } = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>() }))
vi.mock('@/lib/api', () => ({ api: { get } }))

const firma = (url: string): Respuesta => ({ data: { url } })
/** Una petición que responde cuando la prueba quiere. */
function retenida() {
  let responder: (r: Respuesta) => void = () => {}
  let fallar: (e: Error) => void = () => {}
  get.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        responder = resolve
        fallar = reject
      }),
  )
  return { responder: (r: Respuesta) => responder(r), fallar: (e: Error) => fallar(e) }
}

beforeEach(() => {
  get.mockReset()
  endSession()
  bindSessionOwner('cajera-a')
})

it('con la misma cuenta la firma se reutiliza (control)', async () => {
  get.mockResolvedValue(firma('https://firmada/a'))
  await getProofUrl('o-1', 'ruta')
  expect(await getProofUrl('o-1', 'ruta')).toBe('https://firmada/a')
  expect(get).toHaveBeenCalledTimes(1)
})

it('entra B: la firma que pidió A no se reutiliza, se vuelve a pedir', async () => {
  get.mockResolvedValueOnce(firma('https://firmada/a')).mockResolvedValueOnce(firma('https://b'))
  await getProofUrl('o-1', 'ruta')
  bindSessionOwner('cajera-b')
  expect(await getProofUrl('o-1', 'ruta')).toBe('https://b')
  expect(get).toHaveBeenCalledTimes(2)
})

it('la misma cajera cierra sesión y vuelve a entrar: tampoco se reutiliza', async () => {
  get.mockResolvedValue(firma('https://firmada/a'))
  await getProofUrl('o-1', 'ruta')
  endSession()
  bindSessionOwner('cajera-a')
  await getProofUrl('o-1', 'ruta')
  expect(get).toHaveBeenCalledTimes(2)
})

it('la petición de A responde con B dentro: ni se entrega ni se guarda, y B no comparte la que estaba en vuelo', async () => {
  const deA = retenida()
  const pedidaPorA = getProofUrl('o-1', 'ruta')
  bindSessionOwner('cajera-b')
  const deB = retenida()
  const pedidaPorB = getProofUrl('o-1', 'ruta')
  expect(get).toHaveBeenCalledTimes(2)

  deB.responder(firma('https://b'))
  expect(await pedidaPorB).toBe('https://b')
  deA.responder(firma('https://firmada/a'))
  expect(await pedidaPorA).toBeNull()
  expect(await getProofUrl('o-1', 'ruta')).toBe('https://b')
})

it('el fallo tardío de la petición de A no borra la firma de B', async () => {
  const deA = retenida()
  const pedidaPorA = getProofUrl('o-1', 'ruta')
  bindSessionOwner('cajera-b')
  get.mockResolvedValueOnce(firma('https://b'))
  await getProofUrl('o-1', 'ruta')
  deA.fallar(new Error('sin señal'))
  await expect(pedidaPorA).rejects.toThrow('sin señal')
  expect(await getProofUrl('o-1', 'ruta')).toBe('https://b')
  expect(get).toHaveBeenCalledTimes(2)
})
