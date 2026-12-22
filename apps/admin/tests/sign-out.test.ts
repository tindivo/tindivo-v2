import { beforeEach, expect, it, vi } from 'vitest'

/** `signOut` devuelve el error en vez de lanzarlo y conserva la sesión: el panel tiene que decirlo (R-5). */

let cerrar: () => Promise<'ok' | 'error'> = async () => 'ok'
vi.mock('@tindivo/supabase', () => ({ closeLocalSession: () => cerrar() }))
vi.mock('@tindivo/ui', () => ({ unsubscribeFromPush: async () => 'unsubscribed' }))
vi.mock('../lib/api', () => ({ api: { request: vi.fn() } }))
vi.mock('../lib/supabase/client', () => ({ getSupabaseBrowser: () => ({}) }))

const { closeSession, SIGN_OUT_ERROR } = await import('../lib/sign-out')
const avisar = vi.fn()

beforeEach(() => {
  avisar.mockClear()
  vi.stubGlobal('alert', avisar)
})

it('cerrada, no avisa', async () => {
  cerrar = async () => 'ok'
  await closeSession()
  expect(avisar).not.toHaveBeenCalled()
})

it('si no se cerró, avisa', async () => {
  cerrar = async () => 'error'
  await closeSession()
  expect(avisar).toHaveBeenCalledExactlyOnceWith(SIGN_OUT_ERROR)
})

it('pulsar dos veces avisa una sola; después se puede reintentar', async () => {
  let soltar: (r: 'error') => void = () => {}
  cerrar = () =>
    new Promise((resolve) => {
      soltar = resolve
    })
  const primera = closeSession()
  await closeSession()
  await vi.waitFor(() => {
    soltar('error')
    expect(avisar).toHaveBeenCalledTimes(1)
  })
  await primera

  cerrar = async () => 'error'
  await closeSession()
  expect(avisar).toHaveBeenCalledTimes(2)
})
