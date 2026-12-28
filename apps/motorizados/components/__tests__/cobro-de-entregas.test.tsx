// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApiError } from '@tindivo/api-client'
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * CAX-DE-001: el resultado de un cobro de Entregas vivía en la ficha que lo envió. Si se salía antes de la respuesta, el
 * fallo no se decía en ningún sitio y al volver se ofrecía cobrar otra vez.
 * CAX-DE-002: tras un reintento la ficha decía el método que se envió, no el que guardó el servidor.
 *
 * El servidor de aquí hace lo que `driver_courier_step`: repetir un paso ya dado sale bien y no cambia el método.
 */

const FRASE = 'Si ya cobraste, no vuelvas a cobrar.'
const DUDA = 'No sabemos si tu cobro de la entrega #CCCC2345 se registró. No vuelvas a cobrar.'
const SIN_METODO = 'Cobrado · falta confirmar cómo'

class FakePointerEvent extends MouseEvent {
  pointerType = 'touch'
  pointerId = 1
}
vi.stubGlobal('PointerEvent', FakePointerEvent)
window.matchMedia = ((media: string) => ({
  matches: true,
  media,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => null }))

type Paso = { step: string; paymentMethod?: string }
const enviados: Paso[] = []
let fila: Record<string, unknown>
/** Qué pasa con el envío: por defecto llega y se contesta. */
let envio: (registra: () => void) => Promise<unknown>
let lee: () => Promise<unknown>
const lectura = async () => ({ data: { mine: true, order: { ...fila } } })
const registra = (paso: Paso) => {
  if (fila.status === 'delivered') return
  fila = {
    ...fila,
    status: paso.step === 'deliver' ? 'delivered' : 'picked_up',
    ...(paso.paymentMethod ? { transportCollected: true, paymentMethod: paso.paymentMethod } : {}),
  }
}
vi.mock('@/lib/api', () => ({
  api: { get: () => lee() },
  apiWithToken: () => ({
    get: () => lee(),
    post: (_path: string, paso: Paso) => {
      enviados.push(paso)
      return envio(() => registra(paso))
    },
  }),
}))
vi.mock('@/lib/supabase/client', async () => {
  const { sessionOwner } = await import('@/lib/session-scope')
  return {
    getSupabaseBrowser: () => ({
      auth: {
        getSession: async () => {
          const id = sessionOwner()
          return { data: { session: id ? { user: { id }, access_token: id } : null } }
        },
      },
    }),
  }
})

const { resetCourierAttemptsForTests } = await import('@/lib/courier-attempts')
const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { DiscardedDeliveriesNotice } = await import('../discarded-deliveries-notice')
const { CourierMineItem } = await import('../home/courier-section')
const { default: EntregaPage } = await import('@/app/entrega/[id]/page')

const corte = () => new TypeError('Failed to fetch')
const caido = () =>
  new ApiError({
    type: 'about:blank',
    title: 'x',
    status: 503,
    code: 'internal_error',
    detail: 'Caído',
  })
const sinRed = async () => {
  throw corte()
}
/** La primera lectura es la de la ficha; las demás no salen. */
const soloLaFicha = (order: Record<string, unknown>) => {
  let primera = true
  return async () => {
    if (!primera) throw corte()
    primera = false
    return { data: { mine: true, order } }
  }
}
const punto = (name: string) => ({
  name,
  phone: null,
  referenceText: `Casa de ${name}`,
  coordinates: { lat: -9.1, lng: -78.1 },
})

beforeEach(() => {
  localStorage.clear()
  enviados.length = 0
  envio = async (guarda) => guarda()
  lee = lectura
  fila = {
    id: 'c1',
    shortId: 'CCCC2345',
    status: 'picked_up',
    requesterName: 'Rosa',
    origin: punto('Rosa'),
    destination: punto('Luis'),
    itemDescription: 'Un sobre',
    isFragile: false,
    driverNote: null,
    payer: 'destination',
    feeAmount: 5,
    transportCollected: false,
    paymentMethod: null,
    createdAt: '2026-12-20T00:00:00Z',
    acceptedAt: '2026-12-20T00:05:00Z',
    acceptDeadline: null,
    deliveredAt: null,
  }
  bindSessionOwner('driver-a')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetCourierAttemptsForTests()
  resetSessionScopeForTests()
})

const respira = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
const vuelveLaRed = async () => {
  act(() => void window.dispatchEvent(new Event('online')))
  await respira()
}
const abreFicha = async () => {
  const params = Promise.resolve({ id: 'c1' })
  let vista = {} as ReturnType<typeof render>
  await act(async () => {
    vista = render(
      <Suspense>
        <EntregaPage params={params} />
      </Suspense>,
    )
  })
  await respira()
  return vista
}
const boton = (name: RegExp) => screen.queryByRole('button', { name })
const cobra = async (metodo: RegExp) => {
  if (!boton(metodo)) fireEvent.click(boton(/^(Entregado|Ya recogí)$/) as HTMLElement)
  fireEvent.click(boton(metodo) as HTMLElement)
  await respira()
}
const avisos = () => screen.queryAllByRole('alert').map((a) => a.textContent)
const texto = () => document.body.textContent
const seDesliza = () => document.querySelector('[data-swipe-card]') != null

/** Se toca «Efectivo» con el envío retenido y se sale de la ficha. */
const cobraYSale = async () => {
  const r = { falla: async (_e: Error) => {} }
  envio = () =>
    new Promise((_ok, no) => {
      r.falla = async (e) => {
        no(e)
        await respira()
      }
    })
  const ficha = await abreFicha()
  await cobra(/Efectivo/)
  ficha.unmount()
  return r
}

describe('CAX-DE-001 · se cobra y se sale de la ficha antes de la respuesta', () => {
  beforeEach(() => {
    render(<DiscardedDeliveriesNotice />)
  })

  it('mientras viaja, ni una ficha nueva ni la tarjeta ofrecen cobrar', async () => {
    await cobraYSale()
    const ficha = await abreFicha()
    expect(screen.getByRole('status').textContent).toContain('No sabemos si se registró')
    expect(boton(/^Entregado$/)).toBeNull()
    ficha.unmount()

    render(<CourierMineItem order={fila as never} onChanged={() => {}} />)
    expect(seDesliza()).toBe(false)
    expect(texto()).toContain('Falta confirmar')
  })

  it.each([
    ['un corte', corte],
    ['un 5xx', caido],
  ])('%s, y no se puede preguntar: aviso, y una ficha nueva no ofrece cobrar', async (_n, err) => {
    const r = await cobraYSale()
    expect(avisos()).toEqual([])
    lee = sinRed
    await r.falla(err())
    expect(avisos()).toEqual([DUDA])

    lee = soloLaFicha(fila)
    const nueva = await abreFicha()
    expect(boton(/^Entregado$/)).toBeNull()
    expect(texto()).toContain(`No sabemos si se registró. ${FRASE}`)
    nueva.unmount()

    // Vuelve la señal, y no había quedado: se dice, y se puede registrar otra vez.
    lee = lectura
    await vuelveLaRed()
    expect(avisos()[0]).toMatch(/^Tu cobro de la entrega #CCCC2345 no se registró: /)
    expect(avisos()[0]).toContain(FRASE)
    await abreFicha()
    expect(boton(/^Entregado$/)).not.toBeNull()
    expect(texto()).toContain(FRASE)
    expect(enviados).toHaveLength(1)
  })

  it('había quedado y se perdió la respuesta: al preguntar se va el aviso y no se cobra otra vez', async () => {
    const vieja = { ...fila }
    const r = await cobraYSale()
    lee = sinRed
    registra(enviados[0] as Paso)
    await r.falla(corte())
    expect(avisos()).toEqual([DUDA])

    lee = lectura
    await vuelveLaRed()
    expect(avisos()).toEqual([])
    // El tablero aún trae la vieja.
    render(<CourierMineItem order={vieja as never} onChanged={() => {}} />)
    expect(texto()).toContain('Cobrado · efectivo')
    expect(seDesliza()).toBe(false)
  })

  it('cerrar el aviso no vuelve a ofrecer el cobro', async () => {
    const r = await cobraYSale()
    lee = sinRed
    await r.falla(corte())
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar aviso de la entrega #CCCC2345' }))
    expect(avisos()).toEqual([])
    render(<CourierMineItem order={fila as never} onChanged={() => {}} />)
    expect(seDesliza()).toBe(false)
  })

  it('es de quien cobró: otra cuenta no ve nada, y al volver sigue ahí', async () => {
    const r = await cobraYSale()
    lee = sinRed
    act(() => bindSessionOwner('driver-b'))
    await r.falla(corte())
    expect(avisos()).toEqual([])
    act(() => bindSessionOwner('driver-a'))
    await respira()
    expect(avisos()).toEqual([DUDA])
  })

  it('se recarga con el envío en curso: no se reenvía; se pregunta, y un «no» solo vale a los 45 s', async () => {
    await cobraYSale()
    cleanup()
    // Lo de la memoria se va; lo del teléfono queda.
    resetCourierAttemptsForTests()

    render(<DiscardedDeliveriesNotice />)
    await abreFicha()
    expect(boton(/^Entregado$/)).toBeNull()

    const luego = Date.now() + 46_000
    vi.spyOn(Date, 'now').mockReturnValue(luego)
    await vuelveLaRed()
    expect(boton(/^Entregado$/)).not.toBeNull()
    expect(texto()).toContain(FRASE)
    expect(enviados).toHaveLength(1)
  })

  it('con el almacenamiento lleno vale en esta sesión, y lo dice', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('x', 'QuotaExceededError')
    })
    const r = await cobraYSale()
    lee = sinRed
    await r.falla(corte())
    expect(avisos()).toEqual([`${DUDA}Anótalo: este aviso se borra si cierras la app.`])
  })

  it('un paso sin cobro que falla con la ficha cerrada también se dice', async () => {
    fila = { ...fila, status: 'accepted' }
    let falla = (_e: Error) => {}
    envio = () => new Promise((_ok, no) => (falla = no))
    const ficha = await abreFicha()
    fireEvent.click(boton(/^Ya recogí$/) as HTMLElement)
    await respira()
    ficha.unmount()
    falla(corte())
    await respira()
    expect(avisos()).toEqual([
      'Tu recojo de la entrega #CCCC2345 no se registró: No se pudo guardar. Intenta de nuevo.',
    ])
  })
})

describe('CAX-DE-002 · el método es el que guardó el servidor', () => {
  /** El efectivo entra, la respuesta se pierde, y lo que se lee aún es de antes. */
  const pierdeLaRespuesta = async () => {
    const vieja = { ...fila }
    lee = async () => ({ data: { mine: true, order: vieja } })
    envio = async (guarda) => {
      guarda()
      throw corte()
    }
    await abreFicha()
    await cobra(/Efectivo/)
    envio = async (guarda) => guarda()
  }

  it('reintento con Yape: dice efectivo', async () => {
    await pierdeLaRespuesta()
    lee = lectura
    await cobra(/Yape/)
    expect(enviados.map((e) => e.paymentMethod)).toEqual(['cash', 'yape'])
    expect(texto()).toContain('Cobrado · efectivo')
    expect(texto()).not.toContain('Cobrado · Yape')
  })

  it('reintento con Yape y no se puede releer: dice que falta comprobarlo; al releer, efectivo', async () => {
    render(<DiscardedDeliveriesNotice />)
    await pierdeLaRespuesta()
    lee = sinRed
    await cobra(/Yape/)
    expect(texto()).toContain(SIN_METODO)
    expect(texto()).not.toContain('Cobrado · Yape')
    lee = lectura
    await vuelveLaRed()
    expect(texto()).toContain('Cobrado · efectivo')
  })

  it('cobrado al recoger y no se puede releer: ni el método enviado, ni otra vez el cobro', async () => {
    fila = { ...fila, status: 'accepted', payer: 'origin' }
    await abreFicha()
    lee = sinRed
    await cobra(/Yape/)
    expect(texto()).toContain(SIN_METODO)
    expect(boton(/^Ya recogí$/)).toBeNull()
    expect(boton(/^Entregado$/)).not.toBeNull()
  })
})
