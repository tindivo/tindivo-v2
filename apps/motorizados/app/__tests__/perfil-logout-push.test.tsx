// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * CAX-D-009 (revisión ajena): al cerrar sesión, ningún sondeo vuelve a dar de alta los avisos de quien se va. La barra
 * superior y `/perfil` montan cada una su `usePushSubscription`, con su propio freno: la baja la hacía una y el sondeo
 * de la otra la deshacía antes de que terminara el cierre. Corre la página real con los dos hooks.
 *
 * D-R2-5: lo mismo desde OTRA pestaña, que es una copia nueva de los módulos (su propia memoria) sobre el mismo
 * `localStorage`, la misma sesión y la misma suscripción del navegador.
 */

vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'AAAA')
const { replace, salir } = vi.hoisted(() => ({ replace: vi.fn(), salir: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }))
vi.mock('@/hooks/use-availability', () => ({
  useAvailability: () => ({ available: true, setAvailable: () => {} }),
}))
vi.mock('@/lib/supabase/client', () => {
  const session = { user: { id: 'a', user_metadata: {} }, access_token: 'tok-a' }
  return {
    getSupabaseBrowser: () => ({
      auth: {
        getSession: async () => ({ data: { session } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
      from: () => ({ select: () => ({ maybeSingle: async () => ({ data: null }) }) }),
    }),
  }
})
vi.mock('@tindivo/supabase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tindivo/supabase')>()),
  signOutLocal: salir,
  signOutEverywhere: salir,
}))
/** El cierre en el servidor espera hasta `cerrar(...)`. */
let cerrar: (r: { error: Error | null }) => void = () => {}

type Pendiente = { method: string; resolve: (r: Response) => void }
const enviadas: Pendiente[] = []
/** Lo que se queda sin respuesta. */
let colgar: (method: string) => boolean = () => false
const respuesta = (method: string) =>
  method === 'GET'
    ? new Response('{"data":{"owned":true,"exists":true,"devices":[]}}')
    : new Response(null, { status: 204 })
vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
  const method = init.method ?? 'GET'
  return new Promise<Response>((resolve) => {
    enviadas.push({ method, resolve })
    if (!colgar(method)) resolve(respuesta(method))
  })
})
const cuantas = (method: string) => enviadas.filter((e) => e.method === method).length

/** La suscripción de este navegador. */
let suscrita = false
const suscripcion = {
  endpoint: 'https://push/ep-1',
  toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }),
  unsubscribe: async () => {
    suscrita = false
    return true
  },
}
const registro = {
  pushManager: {
    getSubscription: async () => (suscrita ? suscripcion : null),
    subscribe: async () => {
      suscrita = true
      return suscripcion
    },
  },
}
vi.stubGlobal('Notification', { permission: 'granted' })
vi.stubGlobal('PushManager', class {})
Object.defineProperty(navigator, 'serviceWorker', {
  configurable: true,
  value: {
    ready: Promise.resolve(registro),
    getRegistration: async () => registro,
    addEventListener: () => {},
    removeEventListener: () => {},
  },
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { default: PerfilPage } = await import('../(driver)/perfil/page')
const { ShiftStatus } = await import('@/components/shift-status')

const reposo = () => act(() => new Promise<void>((r) => setTimeout(r, 30)))
async function sondeo() {
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await reposo()
}
async function abrir() {
  render(
    <>
      <ShiftStatus name="Ana" />
      <PerfilPage />
    </>,
  )
  await screen.findByRole('button', { name: /Cerrar sesión$/ })
  await reposo()
}

/** La barra superior de otra pestaña, con todo lo suyo cargado de nuevo. */
async function abrirOtraPestana() {
  vi.resetModules()
  const { bindSessionOwner: entrar } = await import('@/lib/session-scope')
  entrar('a')
  const { ShiftStatus: Barra } = await import('@/components/shift-status')
  render(<Barra name="Ana" />)
  await reposo()
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('tindivo:push:last-sent-endpoint', suscripcion.endpoint)
  enviadas.length = 0
  colgar = () => false
  suscrita = true
  replace.mockClear()
  salir.mockReset().mockImplementation(
    () =>
      new Promise((r) => {
        cerrar = r
      }),
  )
  vi.stubGlobal('confirm', () => true)
  vi.stubGlobal('alert', () => {})
  resetSessionScopeForTests()
  bindSessionOwner('a')
})
afterEach(async () => {
  cleanup()
  for (const e of enviadas) e.resolve(respuesta(e.method))
  await reposo()
  resetSessionScopeForTests()
})

describe.each([
  ['Cerrar sesión', /Cerrar sesión$/],
  ['en todos los dispositivos', /todos/i],
])('«%s»', (_caso, boton) => {
  it('un sondeo de la barra detrás de la baja no vuelve a dar de alta a quien sale', async () => {
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: boton }))
    await vi.waitFor(() => expect(salir).toHaveBeenCalled())
    expect(suscrita).toBe(false)
    await sondeo()
    expect(cuantas('POST')).toBe(0)
    expect(suscrita).toBe(false)

    await act(async () => cerrar({ error: null }))
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/'))
  })

  it('el sondeo de otra pestaña, o una que se abre entonces, tampoco (D-R2-5)', async () => {
    await abrir()
    await abrirOtraPestana()
    fireEvent.click(screen.getByRole('button', { name: boton }))
    await vi.waitFor(() => expect(salir).toHaveBeenCalled())
    await sondeo()
    await abrirOtraPestana()
    expect(cuantas('POST')).toBe(0)
    expect(suscrita).toBe(false)
    await act(async () => cerrar({ error: null }))
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/'))
    await sondeo()
    expect(cuantas('POST')).toBe(0)
  })

  it('una pestaña con la versión anterior los repone mientras espera: al salir, el equipo deja de sonar (D-R2-5)', async () => {
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: boton }))
    await vi.waitFor(() => expect(salir).toHaveBeenCalled())
    suscrita = true
    await act(async () => cerrar({ error: null }))
    await vi.waitFor(() => expect(suscrita).toBe(false))
  })

  it('si el cierre falla y sigue dentro, recupera sus avisos sin esperar al siguiente sondeo', async () => {
    const aviso = vi.fn()
    vi.stubGlobal('alert', aviso)
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: boton }))
    await vi.waitFor(() => expect(salir).toHaveBeenCalled())
    expect(suscrita).toBe(false)
    await act(async () => cerrar({ error: new Error('sin red') }))
    await vi.waitFor(() => expect(cuantas('POST')).toBe(1))
    expect(suscrita).toBe(true)
    expect(replace).not.toHaveBeenCalled()
    expect(aviso.mock.calls).toEqual(
      boton.test('Cerrar sesión')
        ? [['No se pudo cerrar la sesión. Revisa tu conexión e intenta de nuevo.']]
        : [['No se pudo completar. Revisa tu conexión e intenta de nuevo.']],
    )
  })
})

it.each([
  [
    'el servidor no confirmó los demás',
    Object.assign(new Error('x'), { code: 'global_sign_out_unconfirmed' }),
    'No pudimos cerrar tus otros celulares. Entra otra vez y repítelo.',
  ],
  [
    'no hay red',
    new Error('Failed to fetch'),
    'No se pudo completar. Revisa tu conexión e intenta de nuevo.',
  ],
])('«en todos los dispositivos» y %s: el aviso dice qué hacer', async (_caso, error, texto) => {
  const aviso = vi.fn()
  vi.stubGlobal('alert', aviso)
  await abrir()
  fireEvent.click(screen.getByRole('button', { name: /todos/i }))
  await vi.waitFor(() => expect(salir).toHaveBeenCalled())
  await act(async () => cerrar({ error }))
  await vi.waitFor(() => expect(aviso).toHaveBeenCalledWith(texto))
  expect(replace).not.toHaveBeenCalled()
})

it('si el cierre no responde nunca, a los 60 s la cuenta que sigue dentro recupera sus avisos', async () => {
  await abrir()
  vi.useFakeTimers()
  try {
    fireEvent.click(screen.getByRole('button', { name: /Cerrar sesión$/ }))
    const sondeoA = async (ms: number) => {
      await act(() => vi.advanceTimersByTimeAsync(ms))
      document.dispatchEvent(new Event('visibilitychange'))
      await act(() => vi.advanceTimersByTimeAsync(10))
    }
    await sondeoA(50_000)
    expect(salir).toHaveBeenCalled()
    expect(suscrita).toBe(false)
    // Dos minutos: el freno ya se soltó, y pasó también el minuto entre dos altas automáticas.
    await sondeoA(120_000)
    expect(suscrita).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  ['nadie más entró: se da de baja la que repuso un sondeo', null, false],
  ['ya entró otra cuenta: la suscripción es suya y no se toca (control)', 'b', true],
])('el cierre sale bien después de vencer el freno y %s', async (_caso, entra, queda) => {
  await abrir()
  vi.useFakeTimers()
  try {
    fireEvent.click(screen.getByRole('button', { name: /Cerrar sesión$/ }))
    await act(() => vi.advanceTimersByTimeAsync(170_000))
    document.dispatchEvent(new Event('visibilitychange'))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(suscrita).toBe(true)

    act(() => bindSessionOwner(entra))
    await act(async () => cerrar({ error: null }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(replace).toHaveBeenCalledWith('/')
    expect(suscrita).toBe(queda)
  } finally {
    vi.useRealTimers()
  }
})

it('con un alta colgada, «Cerrar sesión» da de baja los avisos igual y no espera a que termine', async () => {
  suscrita = false
  colgar = (method) => method === 'POST'
  await abrir()
  expect(cuantas('POST')).toBe(1)
  fireEvent.click(screen.getByRole('button', { name: /Cerrar sesión$/ }))
  await vi.waitFor(() => expect(salir).toHaveBeenCalled(), { timeout: 4_000 })
  expect(cuantas('DELETE')).toBe(1)
  expect(suscrita).toBe(false)
})
