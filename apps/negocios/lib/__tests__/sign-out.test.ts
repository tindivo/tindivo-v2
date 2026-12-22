import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `supabase-js` devuelve el error de `signOut` en vez de lanzarlo y, sin red o con un 5xx, conserva la sesión. El panel
 * lo ignoraba: la cajera veía el login, pero al recargar volvía a estar dentro (R-5 de la revisión de cf84aefb).
 */

let error: { message: string } | null = null
let alCerrar: () => void = () => {}
const olvidarApagado = vi.fn()
vi.mock('@tindivo/supabase', () => ({
  signOutLocal: async () => {
    alCerrar()
    return { error }
  },
}))
vi.mock('@tindivo/ui', () => ({ unsubscribeFromPush: async () => 'unsubscribed' }))
vi.mock('@/hooks/use-push-status', () => ({ olvidarApagado: () => olvidarApagado() }))
vi.mock('../api', () => ({ api: { request: vi.fn() } }))
vi.mock('../supabase/client', () => ({ getSupabaseBrowser: () => ({}) }))

const { bindSessionOwner, sessionEpoch, sessionOwner } = await import('../session-scope')
const { signOutDevice } = await import('../sign-out')

beforeEach(() => {
  error = null
  alCerrar = () => {}
  olvidarApagado.mockClear()
  bindSessionOwner(null)
  bindSessionOwner('cajera-a')
})

describe('signOutDevice del panel del negocio', () => {
  it('si el servidor confirma, la sesión queda cerrada y se olvida el apagado de avisos', async () => {
    expect(await signOutDevice()).toBe('ok')
    expect(sessionOwner()).toBeNull()
    expect(olvidarApagado).toHaveBeenCalledTimes(1)
  })

  it('si falla, lo dice y la cajera sigue siendo la dueña de su estado local', async () => {
    error = { message: 'Failed to fetch' }
    const antes = sessionEpoch()

    expect(await signOutDevice()).toBe('error')
    expect(sessionOwner()).toBe('cajera-a')
    // Lo que estaba en vuelo antes de pulsar no se recupera: la época no vuelve atrás.
    expect(sessionEpoch()).toBeGreaterThan(antes)
    expect(olvidarApagado).not.toHaveBeenCalled()
  })

  it('si falla cuando ya entró otra cajera, no le quita su estado local', async () => {
    error = { message: 'Failed to fetch' }
    alCerrar = () => bindSessionOwner('cajera-b')

    expect(await signOutDevice()).toBe('error')
    expect(sessionOwner()).toBe('cajera-b')
  })
})
