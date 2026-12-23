import { beforeEach, expect, it, vi } from 'vitest'

/** `signOut` devuelve el error en vez de lanzarlo y conserva la sesión: el panel tiene que decirlo (R-5). */

let cerrar: (cuenta?: string) => Promise<'ok' | 'error' | 'stale'> = async () => 'ok'
let cuenta: string | null = 'admin-a'
let alDarDeBaja: () => void = () => {}
let sigue: boolean | undefined
let lecturas = 0
vi.mock('@tindivo/supabase', () => ({
  closeLocalSession: (_client: unknown, account?: string) => cerrar(account),
}))
vi.mock('@tindivo/ui', () => ({
  unsubscribeFromPush: async (_del: unknown, seguir?: () => Promise<boolean>) => {
    alDarDeBaja()
    sigue = await seguir?.()
    return 'unsubscribed'
  },
}))
vi.mock('../lib/api', () => ({ api: { request: vi.fn() } }))
vi.mock('../lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => {
        lecturas++
        return { data: { session: cuenta ? { user: { id: cuenta } } : null } }
      },
    },
  }),
}))

const { closeSession, SIGN_OUT_ERROR, signOutDevice } = await import('../lib/sign-out')
const avisar = vi.fn()

beforeEach(() => {
  avisar.mockClear()
  cuenta = 'admin-a'
  alDarDeBaja = () => {}
  vi.stubGlobal('alert', avisar)
})

it('cerrada, no avisa', async () => {
  cerrar = async () => 'ok'
  await closeSession()
  expect(avisar).not.toHaveBeenCalled()
})

it('dice quién sale: es lo que impide que el cierre borre la sesión de quien entre (CAX-D-008)', async () => {
  const cerrarla = vi.fn(async () => 'stale' as const)
  cerrar = cerrarla
  expect(await signOutDevice()).toBe('stale')
  expect(cerrarla).toHaveBeenCalledExactlyOnceWith('admin-a')
})

it('si no se cerró, avisa', async () => {
  cerrar = async () => 'error'
  await closeSession()
  expect(avisar).toHaveBeenCalledExactlyOnceWith(SIGN_OUT_ERROR)
})

it('si entró otra cuenta durante la baja, no le quita los avisos ni le cierra la sesión', async () => {
  const cerrarla = vi.fn(async () => 'ok' as const)
  cerrar = cerrarla
  alDarDeBaja = () => {
    cuenta = 'admin-b'
  }
  expect(await signOutDevice()).toBe('stale')
  expect(sigue).toBe(false)
  expect(cerrarla).not.toHaveBeenCalled()
})

it('sin sesión legible lee una sola vez: sin red cada lectura tarda y retrasaría el aviso', async () => {
  cuenta = null
  lecturas = 0
  cerrar = async () => 'error'
  expect(await signOutDevice()).toBe('error')
  expect(lecturas).toBe(1)
})

it('si el cierre falla con otra cuenta ya dentro, no le avisa', async () => {
  cerrar = async () => {
    cuenta = 'admin-b'
    return 'error'
  }
  await closeSession()
  expect(sigue).toBe(true)
  expect(avisar).not.toHaveBeenCalled()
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
