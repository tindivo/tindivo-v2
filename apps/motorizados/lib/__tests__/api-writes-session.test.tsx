// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-005, revisión ajena, cuarta pasada. Las escrituras con `api` firmaban con el token vigente AL ENVIAR, leído de
 * forma asíncrona dentro del cliente: si A pulsaba y entraba B mientras tanto, la escritura salía a nombre de B
 * (ponerse en turno, responder un traspaso, reportar un incidente, entregar efectivo…).
 *
 * Ahora `api` fija la cuenta y el dueño AL LLAMAR a una escritura y, si al leer el token ya son otros, la aborta sin
 * enviar (`StaleSessionError`). Las lecturas siguen firmando con la sesión vigente: ya las descarta por cuenta quien
 * las publica.
 *
 * Y «Ir a turno» (`setAvailable`), que espera la sesión antes de escribir, fija la identidad en su primera línea.
 *
 * Corren `api.ts`, el store de disponibilidad y la hoja de incidentes reales; se simulan `fetch` y Supabase.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
const leerSesion = async () => ({ data: { session: sesionActual } })
let getSession: () => Promise<{ data: { session: Sesion } }> = leerSesion
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: () => getSession(),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}))

const enviadas: { method: string; path: string; auth: string | null }[] = []
vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
  enviadas.push({
    method: init.method ?? 'GET',
    path: new URL(url).pathname.replace('/api/v1', ''),
    auth: new Headers(init.headers).get('authorization'),
  })
  return Promise.resolve(
    new Response(JSON.stringify({ data: { available: true, withinSchedule: true } })),
  )
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { api, StaleSessionError } = await import('../api')
const { useAvailability } = await import('@/hooks/use-availability')
const { IncidentSheet } = await import('@/components/order/incident-sheet')
const { renderHook } = await import('@testing-library/react')

function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}
/** La próxima lectura de sesión se queda en vuelo hasta `soltar()`, y devuelve la sesión DE ESE MOMENTO. */
function lecturaDiferida() {
  let soltar: () => void = () => {}
  let pedida = false
  getSession = () => {
    pedida = true
    getSession = leerSesion
    return new Promise((r) => {
      soltar = () => r({ data: { session: sesionActual } })
    })
  }
  return { soltar: () => soltar(), pedida: () => pedida }
}
const escrituras = () => enviadas.filter((e) => e.method !== 'GET')

beforeEach(() => {
  enviadas.length = 0
  getSession = leerSesion
  sesionActual = null
  resetSessionScopeForTests()
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('api · una escritura no sale a nombre de otra cuenta', () => {
  it.each([
    ['post', () => api.post('/driver/incidents', {})],
    ['request DELETE', () => api.request('/push/subscriptions', { method: 'DELETE', body: {} })],
    ['put', () => api.put('/x', {})],
    ['patch', () => api.patch('/x', {})],
    ['delete', () => api.delete('/x')],
  ] as const)('%s: A escribe, entra B mientras se lee el token: no sale nada y se aborta', async (_m, escribir) => {
    entra('a')
    const lectura = lecturaDiferida()
    const escritura = escribir()
    await vi.waitFor(() => expect(lectura.pedida()).toBe(true))
    entra('b')
    lectura.soltar()

    await expect(escritura).rejects.toBeInstanceOf(StaleSessionError)
    expect(enviadas).toEqual([])
  })

  it('al escribir, la sesión de Supabase ya es B aunque el dueño resuelto siga siendo A: se aborta', async () => {
    entra('a')
    sesionActual = { user: { id: 'b' }, access_token: 'tok-b' }
    await expect(api.post('/driver/incidents', {})).rejects.toBeInstanceOf(StaleSessionError)
    expect(enviadas).toEqual([])
  })

  it('A escribe, sale y vuelve a entrar mientras se lee el token: la cuenta de cuando pidió ya no está, se aborta', async () => {
    entra('a')
    const lectura = lecturaDiferida()
    const escritura = api.post('/driver/incidents', {})
    await vi.waitFor(() => expect(lectura.pedida()).toBe(true))
    bindSessionOwner(null)
    entra('a')
    lectura.soltar()

    await expect(escritura).rejects.toBeInstanceOf(StaleSessionError)
    expect(enviadas).toEqual([])
  })

  it('el arranque (todavía sin dueño, y se conoce mientras se lee el token) no aborta', async () => {
    sesionActual = { user: { id: 'a' }, access_token: 'tok-a' }
    const lectura = lecturaDiferida()
    const escritura = api.post('/push/subscriptions', {})
    await vi.waitFor(() => expect(lectura.pedida()).toBe(true))
    bindSessionOwner('a')
    lectura.soltar()

    await escritura
    expect(escrituras()).toEqual([expect.objectContaining({ auth: 'Bearer tok-a' })])
  })

  it('con la misma cuenta sale con su token (control); las lecturas no se fijan', async () => {
    entra('a')
    await api.post('/driver/incidents', {})
    expect(escrituras()).toEqual([expect.objectContaining({ auth: 'Bearer tok-a' })])

    const lectura = lecturaDiferida()
    const get = api.get('/driver/team')
    await vi.waitFor(() => expect(lectura.pedida()).toBe(true))
    entra('b')
    lectura.soltar()
    await get
    expect(enviadas.at(-1)).toEqual(
      expect.objectContaining({ method: 'GET', auth: 'Bearer tok-b' }),
    )
  })
})

describe('«Ir a turno» fija la identidad en su primera línea', () => {
  it('A pulsa «Ir a turno», entra B mientras se lee la sesión: B no queda en turno', async () => {
    entra('a')
    const av = renderHook(() => useAvailability())
    await vi.waitFor(() =>
      expect(enviadas.some((e) => e.path === '/driver/availability')).toBe(true),
    )
    enviadas.length = 0

    const lectura = lecturaDiferida()
    let resultado: Promise<boolean> = Promise.resolve(true)
    act(() => {
      resultado = av.result.current.setAvailable(true)
    })
    await vi.waitFor(() => expect(lectura.pedida()).toBe(true))
    act(() => entra('b'))
    lectura.soltar()

    expect(await resultado).toBe(false)
    expect(escrituras()).toEqual([])
    expect(av.result.current.error).toBeNull()
  })

  it('con la misma cuenta sale con el token de A (control)', async () => {
    entra('a')
    const av = renderHook(() => useAvailability())
    await vi.waitFor(() => expect(enviadas.length).toBeGreaterThan(0))
    let ok = false
    await act(async () => {
      ok = await av.result.current.setAvailable(true)
    })
    expect(ok).toBe(true)
    expect(escrituras()).toEqual([
      expect.objectContaining({ path: '/driver/availability', auth: 'Bearer tok-a' }),
    ])
  })
})

describe('los llamadores no celebran una escritura abortada', () => {
  it('reporte de incidente: A envía, entra B mientras se lee el token: ni «Reporte enviado» ni POST', async () => {
    entra('a')
    render(<IncidentSheet orderId="o1" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Otro' }))

    const lectura = lecturaDiferida()
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }))
    await vi.waitFor(() => expect(lectura.pedida()).toBe(true))
    entra('b')
    await act(async () => lectura.soltar())
    await act(async () => {})

    expect(escrituras()).toEqual([])
    expect(screen.queryByText('Reporte enviado')).toBeNull()
  })
})
