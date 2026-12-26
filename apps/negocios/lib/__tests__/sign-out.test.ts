import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `supabase-js` devuelve el error de `signOut` en vez de lanzarlo y, sin red o con un 5xx, conserva la sesión. El panel
 * lo ignoraba: la cajera veía el login, pero al recargar volvía a estar dentro (R-5 de la revisión de cf84aefb).
 */

let resultado: 'ok' | 'error' | 'stale' = 'ok'
const cerrar = vi.fn()
let alCerrar: () => void | Promise<void> = () => {}
let alDarDeBaja: () => void = () => {}
let sigue: boolean | undefined
const olvidarApagado = vi.fn()
vi.mock('@tindivo/supabase', () => ({
  closeLocalSession: async (_client: unknown, account?: string) => {
    cerrar(account)
    await alCerrar()
    return resultado
  },
}))
const freno = { release: vi.fn(), signedOut: vi.fn() }
vi.mock('@tindivo/ui', () => ({
  holdPush: () => freno,
  unsubscribeFromPush: async (_del: unknown, seguir?: () => Promise<boolean>) => {
    alDarDeBaja()
    sigue = await seguir?.()
    return 'unsubscribed'
  },
}))
vi.mock('@/hooks/use-push-status', () => ({ olvidarApagado: () => olvidarApagado() }))
vi.mock('../api', () => ({ apiFor: () => ({ request: vi.fn() }) }))
vi.mock('../supabase/client', () => ({ getSupabaseBrowser: () => ({}) }))

const { bindSessionOwner, sessionEpoch, sessionOwner } = await import('../session-scope')
const { closeSession, SIGN_OUT_ERROR, signOutDevice } = await import('../sign-out')

const avisar = vi.fn()

beforeEach(() => {
  resultado = 'ok'
  alCerrar = () => {}
  alDarDeBaja = () => {}
  cerrar.mockClear()
  avisar.mockClear()
  vi.stubGlobal('alert', avisar)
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

  it('dice quién sale: es lo que impide que el cierre borre la sesión de quien entre (CAX-D-008)', async () => {
    resultado = 'stale'
    expect(await signOutDevice()).toBe('stale')
    expect(cerrar).toHaveBeenCalledExactlyOnceWith('cajera-a')
    expect(olvidarApagado).not.toHaveBeenCalled()
  })

  it('si falla, lo dice y su sesión es la misma de antes: no se olvida lo que sabía ni lo que está en vuelo (CAX-D-001)', async () => {
    resultado = 'error'
    const antes = sessionEpoch()

    expect(await signOutDevice()).toBe('error')
    expect(sessionOwner()).toBe('cajera-a')
    expect(sessionEpoch()).toBe(antes)
    expect(olvidarApagado).not.toHaveBeenCalled()
  })

  it('si entró otra cajera mientras fallaba, no le quita su estado ni le toca el aviso', async () => {
    resultado = 'error'
    alCerrar = () => bindSessionOwner('cajera-b')

    expect(await signOutDevice()).toBe('stale')
    expect(sessionOwner()).toBe('cajera-b')
  })

  it('la baja del push sigue con la misma cajera y se corta si entró otra', async () => {
    await signOutDevice()
    expect(sigue).toBe(true)

    bindSessionOwner('cajera-a')
    alDarDeBaja = () => bindSessionOwner('cajera-b')
    await signOutDevice()
    expect(sigue).toBe(false)
  })

  it('si entró otra cajera antes de cerrar, no le cierra la sesión', async () => {
    alDarDeBaja = () => bindSessionOwner('cajera-b')

    expect(await signOutDevice()).toBe('stale')
    expect(cerrar).not.toHaveBeenCalled()
  })
})

describe('closeSession, lo que hace el botón', () => {
  it('cerrada: sigue al login y no avisa', async () => {
    const alSalir = vi.fn()
    await closeSession(alSalir)
    expect(alSalir).toHaveBeenCalledTimes(1)
    expect(avisar).not.toHaveBeenCalled()
  })

  it('si falla: avisa y NO enseña el login', async () => {
    resultado = 'error'
    const alSalir = vi.fn()
    await closeSession(alSalir)
    expect(alSalir).not.toHaveBeenCalled()
    expect(avisar).toHaveBeenCalledExactlyOnceWith(SIGN_OUT_ERROR)
  })

  it('si ya entró otra cajera: ni login ni aviso', async () => {
    alDarDeBaja = () => bindSessionOwner('cajera-b')
    const alSalir = vi.fn()
    await closeSession(alSalir)
    expect(alSalir).not.toHaveBeenCalled()
    expect(avisar).not.toHaveBeenCalled()
  })

  it('pulsar dos veces cierra y avisa una sola; después se puede reintentar', async () => {
    resultado = 'error'
    let soltar: () => void = () => {}
    alCerrar = () =>
      new Promise<void>((resolve) => {
        soltar = resolve
      })
    const primera = closeSession(vi.fn())
    await closeSession(vi.fn())
    await vi.waitFor(() => expect(cerrar).toHaveBeenCalledTimes(1))
    soltar()
    await primera
    expect(avisar).toHaveBeenCalledTimes(1)

    resultado = 'ok'
    alCerrar = () => {}
    const alSalir = vi.fn()
    await closeSession(alSalir)
    expect(alSalir).toHaveBeenCalledTimes(1)
  })
})
