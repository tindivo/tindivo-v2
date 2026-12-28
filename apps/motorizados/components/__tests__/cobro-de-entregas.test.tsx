// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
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
  if (paso.step === 'fail') fila = { ...fila, status: 'cancelled' }
  if (fila.status === 'delivered' || !['pick_up', 'deliver'].includes(paso.step)) return
  fila = {
    ...fila,
    status: paso.step === 'deliver' ? 'delivered' : 'picked_up',
    ...(paso.paymentMethod && !fila.transportCollected
      ? { transportCollected: true, paymentMethod: paso.paymentMethod }
      : {}),
  }
}
/** Lo que devuelve el tablero. */
let tablero: () => Promise<unknown>
vi.mock('@/lib/api', () => ({
  api: { get: (path: string) => (path === '/driver/courier-orders' ? tablero() : lee()) },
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

const intentos = await import('@/lib/courier-attempts')
const { resetCourierAttemptsForTests } = intentos
const { useCourierBoard } = await import('@/hooks/use-courier-board')
const { bindSessionOwner, resetSessionScopeForTests, sessionEpoch } = await import(
  '@/lib/session-scope'
)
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
  tablero = async () => ({ data: { available: [], mine: [{ ...fila }], maxActivePerDriver: 2 } })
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

const relojReal = performance.now.bind(performance)
const horaReal = Date.now.bind(Date)
/** Adelanta el reloj que no se puede cambiar a mano, desde el principio de la prueba. */
const pasan = (ms: number) => {
  vi.spyOn(performance, 'now').mockImplementation(() => relojReal() + ms)
}
const minuto = 60_000
/** Alguien le cambia la hora al teléfono. */
const mueveElReloj = (ms: number) => {
  vi.spyOn(Date, 'now').mockImplementation(() => horaReal() + ms)
}
const abreTarjeta = async (order: Record<string, unknown> = fila) => {
  const vista = render(<CourierMineItem order={order as never} onChanged={() => {}} />)
  await respira()
  return vista
}
const desliza = async (dx = 300) => {
  const card = document.querySelector('[data-swipe-card]') as HTMLElement
  const [de, a] = dx > 0 ? [0, dx] : [-dx, 0]
  fireEvent.pointerDown(card, { clientX: de, clientY: 0, button: 0 })
  fireEvent.pointerMove(card, { clientX: a, clientY: 0 })
  fireEvent.pointerUp(card, { clientX: a, clientY: 0 })
  await respira()
}
const cierraLaHoja = async () => {
  const hoja = screen.queryByRole('dialog')
  if (hoja) fireEvent.click(hoja.parentElement as HTMLElement)
  await respira()
}
/** Las dos pantallas desde las que se cobra. */
const pantallas = {
  ficha: {
    abre: () => abreFicha(),
    avanza: async () => {
      fireEvent.click(boton(/^(Entregado|Ya recogí)$/) as HTMLElement)
      await respira()
    },
    problema: async () => {
      fireEvent.click(boton(/^No se pudo$/) as HTMLElement)
      await respira()
    },
  },
  tarjeta: { abre: abreTarjeta, avanza: () => desliza(), problema: () => desliza(-300) },
}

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

    pasan(46_000)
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

describe.each([
  'ficha',
  'tarjeta',
] as const)('un paso posterior no borra lo del cobro, en la %s', (donde) => {
  const { abre, avanza, problema } = pantallas[donde]
  let vieja: Record<string, unknown>

  /** Cobra al recoger, el servidor lo guarda, y se va la señal antes de releer. */
  const cobraYSeVaLaRed = async () => {
    render(<DiscardedDeliveriesNotice />)
    fila = { ...fila, status: 'accepted', payer: 'origin' }
    vieja = { ...fila }
    const vista = await abre(vieja)
    await avanza()
    lee = sinRed
    fireEvent.click(boton(/Efectivo/) as HTMLElement)
    await respira()
    expect(texto()).toContain(SIN_METODO)
    return vista
  }
  /** Ni la pantalla ni la tarjeta con el tablero viejo vuelven a ofrecer el cobro. */
  const sigueCobrado = async () => {
    expect(texto()).toContain(SIN_METODO)
    expect(texto()).not.toContain('Cobrar al recoger')
    expect(boton(/^Ya recogí$/)).toBeNull()
    cleanup()
    render(<DiscardedDeliveriesNotice />)
    await abreTarjeta(vieja)
    expect(texto()).toContain(SIN_METODO)
    if (seDesliza()) await desliza()
    expect(boton(/Efectivo/)).toBeNull()
  }

  it('«Entregado» falla', async () => {
    await cobraYSeVaLaRed()
    envio = sinRed
    await avanza()
    await vi.waitFor(() => expect(enviados).toHaveLength(2))
    await respira()
    await sigueCobrado()
  })

  it('se sale con «Entregado» en camino', async () => {
    const vista = await cobraYSeVaLaRed()
    envio = () => new Promise(() => {})
    await avanza()
    await vi.waitFor(() => expect(enviados).toHaveLength(2))
    vista.unmount()
    await abreTarjeta(vieja)
    await sigueCobrado()
  })

  it('entran los dos y no se puede releer', async () => {
    await cobraYSeVaLaRed()
    await avanza()
    await vi.waitFor(() => expect(fila.status).toBe('delivered'))
    await respira()
    await sigueCobrado()
  })

  it('«No se pudo» falla tras un cobro que no quedó: la frase sigue, y si el cobro entra tarde se nota', async () => {
    render(<DiscardedDeliveriesNotice />)
    await abre()
    envio = sinRed
    await avanza()
    fireEvent.click(boton(/Efectivo/) as HTMLElement)
    await respira()
    await cierraLaHoja()
    await problema()
    fireEvent.click(boton(/Otro motivo/) as HTMLElement)
    await respira()
    await cierraLaHoja()
    expect(enviados.map((e) => e.step)).toEqual(['deliver', 'fail'])

    await avanza()
    expect(boton(/Efectivo/)).not.toBeNull()
    expect(screen.getByRole('dialog').textContent).toContain(FRASE)

    registra(enviados[0] as Paso)
    await vuelveLaRed()
    expect(boton(/Efectivo/)).toBeNull()
    expect(texto()).toContain('Cobrado · efectivo')
  })
})

describe('un envío que entra después de un «no está cobrada»', () => {
  const NEGADO = /^Tu cobro de la entrega #CCCC2345 no se registró: /
  /** Falla fuera de la ficha y el servidor dice que no: queda el aviso. */
  const negadoYFuera = async () => {
    render(<DiscardedDeliveriesNotice />)
    const r = await cobraYSale()
    await r.falla(corte())
    expect(avisos()[0]).toMatch(NEGADO)
  }

  it.each([
    ['con la hora bien', 0],
    ['con la hora adelantada', 10 * minuto],
    ['con la hora atrasada', -10 * minuto],
  ])('a los 4 minutos, %s: se va el aviso y no se ofrece', async (_n, salto) => {
    await negadoYFuera()
    const vieja = { ...fila }
    if (salto) mueveElReloj(salto)
    pasan(4 * minuto)
    registra(enviados[0] as Paso)
    await vuelveLaRed()
    expect(avisos()).toEqual([])
    await abreTarjeta(vieja)
    expect(seDesliza()).toBe(false)
  })

  it.each([
    'la ficha',
    'el tablero',
  ])('ya no se pregunta, pero lo lee %s: también', async (quien) => {
    await negadoYFuera()
    const vieja = { ...fila }
    pasan(6 * minuto)
    registra(enviados[0] as Paso)
    await vuelveLaRed()
    expect(avisos()[0]).toMatch(NEGADO)

    if (quien === 'la ficha') (await abreFicha()).unmount()
    else renderHook(() => useCourierBoard())
    await respira()
    expect(avisos()).toEqual([])
    await abreTarjeta(vieja)
    expect(seDesliza()).toBe(false)
  })

  it('un reintento que ni llega a salir no hace que se deje de preguntar', async () => {
    await negadoYFuera()
    const { startCourierAttempt } = await import('@/lib/courier-attempts')
    const orden = { ...fila, acceptedAt: String(fila.acceptedAt) } as never
    await act(async () => {
      startCourierAttempt(orden, { step: 'deliver', paymentMethod: 'yape' }, 'driver-a').failed(
        new Error('x'),
        false,
      )
    })
    expect(avisos()[0]).toMatch(NEGADO)
    registra(enviados[0] as Paso)
    await vuelveLaRed()
    expect(avisos()).toEqual([])
  })
})

it.each([
  10 * minuto,
  -10 * minuto,
])('recargada a medio envío con la hora movida (%i ms): la espera es la misma', async (salto) => {
  await cobraYSale()
  cleanup()
  resetCourierAttemptsForTests()
  mueveElReloj(salto)
  render(<DiscardedDeliveriesNotice />)
  await abreFicha()
  await vuelveLaRed()
  expect(boton(/^Entregado$/)).toBeNull()
  pasan(40_000)
  await vuelveLaRed()
  expect(boton(/^Entregado$/)).toBeNull()
  pasan(46_000)
  await vuelveLaRed()
  expect(boton(/^Entregado$/)).not.toBeNull()
})

it('lo que el servidor negó no se vuelve a preguntar', async () => {
  render(<DiscardedDeliveriesNotice />)
  const r = await cobraYSale()
  const lecturas = vi.fn(lectura)
  lee = lecturas
  await r.falla(
    new ApiError({
      type: 'x',
      title: 'x',
      status: 409,
      code: 'conflict',
      detail: 'La entrega cambió',
    }),
  )
  // La de la ficha que envió.
  lecturas.mockClear()
  await vuelveLaRed()
  expect(avisos()).toEqual([
    `Tu cobro de la entrega #CCCC2345 no se registró: La entrega cambió. ${FRASE}`,
  ])
  expect(lecturas).not.toHaveBeenCalled()
})

describe('la soltó y la volvió a aceptar', () => {
  const OTRO = '2026-12-20T03:00:00Z'

  it('un cobro del viaje anterior no se da por hecho ni por negado: no se sabe', async () => {
    render(<DiscardedDeliveriesNotice />)
    const r = await cobraYSale()
    fila = { ...fila, acceptedAt: OTRO, transportCollected: true, paymentMethod: 'yape' }
    await r.falla(corte())
    expect(avisos()).toEqual([DUDA])
  })

  it('lo que se supo del viaje anterior no se pinta en el nuevo', async () => {
    render(<DiscardedDeliveriesNotice />)
    const r = await cobraYSale()
    registra(enviados[0] as Paso)
    await r.falla(corte())
    await abreTarjeta({ ...fila, acceptedAt: OTRO, status: 'picked_up', transportCollected: false })
    expect(texto()).not.toContain('Cobrado')
    expect(seDesliza()).toBe(true)
  })
})

it('ya no es suya: no se sabe si quedó, y se dice así', async () => {
  render(<DiscardedDeliveriesNotice />)
  const r = await cobraYSale()
  lee = async () => {
    throw new ApiError({
      type: 'x',
      title: 'x',
      status: 404,
      code: 'not_found',
      detail: 'No encontramos esa entrega.',
    })
  }
  await r.falla(corte())
  expect(avisos()).toEqual([DUDA])
})

it('lo que se supo con una cuenta no se le pinta a la siguiente', async () => {
  render(<DiscardedDeliveriesNotice />)
  const r = await cobraYSale()
  const vieja = { ...fila }
  registra(enviados[0] as Paso)
  await r.falla(corte())
  act(() => bindSessionOwner('driver-b'))
  await abreTarjeta(vieja)
  expect(texto()).not.toContain('Cobrado')
})

it('con la ficha delante no se repite en el aviso; al salir, sí', async () => {
  render(<DiscardedDeliveriesNotice />)
  envio = sinRed
  const ficha = await abreFicha()
  await cobra(/Efectivo/)
  expect(texto()).toContain(FRASE)
  expect(avisos()).toEqual([])
  ficha.unmount()
  expect(avisos()).toHaveLength(1)
})

it('en la tarjeta, con la hoja abierta: al saberse cobrada se cierra sola', async () => {
  render(<DiscardedDeliveriesNotice />)
  await abreTarjeta()
  await desliza()
  lee = sinRed
  envio = async (guarda) => {
    guarda()
    throw corte()
  }
  fireEvent.click(boton(/Efectivo/) as HTMLElement)
  await respira()
  expect(screen.getByRole('dialog').textContent).toContain(FRASE)
  lee = lectura
  await vuelveLaRed()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('un paso sin cobro que falló se dice también al entrar en la ficha', async () => {
  const RECOJO =
    'Tu recojo de la entrega #CCCC2345 no se registró: No se pudo guardar. Intenta de nuevo.'
  fila = { ...fila, status: 'accepted' }
  render(<DiscardedDeliveriesNotice />)
  let falla = (_e: Error) => {}
  envio = () => new Promise((_ok, no) => (falla = no))
  const ficha = await abreFicha()
  fireEvent.click(boton(/^Ya recogí$/) as HTMLElement)
  await respira()
  ficha.unmount()
  falla(corte())
  await respira()
  expect(avisos()).toEqual([RECOJO])

  await abreFicha()
  expect(avisos()).toEqual([])
  expect(screen.getByText(RECOJO)).toBeTruthy()
  // Al tocarlo otra vez y salir bien, se va.
  envio = async (guarda) => guarda()
  fireEvent.click(boton(/^Ya recogí$/) as HTMLElement)
  await respira()
  expect(screen.queryByText(RECOJO)).toBeNull()
})

it('lo registrado se pinta sobre lo leído antes, y lo leído sobre lo que se daba por entregado', async () => {
  const { afterCourierStep, courierView, startCourierAttempt, courierCharge } = await import(
    '@/lib/courier-attempts'
  )
  const recogida = { ...fila } as never as Parameters<typeof courierView>[0]
  const tablaVieja = { ...recogida, status: 'accepted' as const }
  lee = sinRed
  startCourierAttempt(recogida, { step: 'deliver', paymentMethod: 'cash' }, 'driver-a').ok()
  // Lo último leído es de antes de cobrar, y el tablero es aún más viejo.
  expect(courierView(tablaVieja, courierCharge('c1'), recogida)).toMatchObject({
    status: 'delivered',
    transportCollected: true,
    methodUnread: true,
  })

  const cobrada = { ...recogida, transportCollected: true, paymentMethod: 'cash' as const }
  const entregada = afterCourierStep(afterCourierStep(recogida, 'pick_up', true), 'deliver', false)
  const vista = courierView(entregada, null, cobrada)
  expect(vista).toMatchObject({ status: 'delivered', paymentMethod: 'cash' })
  expect(vista.methodUnread).toBeUndefined()
})

type Vista = Parameters<typeof intentos.courierRead>[0][number]
const vista = (extra: Record<string, unknown> = {}) => ({ ...fila, ...extra }) as unknown as Vista
const toca = (paso: Parameters<typeof intentos.startCourierAttempt>[1]) =>
  intentos.startCourierAttempt(vista(), paso, 'driver-a')
const negado = (detail: string) =>
  new ApiError({ type: 'x', title: 'x', status: 409, code: 'conflict', detail })

describe('el aviso de un paso sin cobro se retira cuando ya no tiene sentido', () => {
  beforeEach(() => {
    lee = sinRed
    fila = { ...fila, status: 'accepted' }
    toca({ step: 'release' }).failed(negado('No se puede'), true)
    expect(intentos.courierNotices()).toHaveLength(1)
  })

  it.each([
    ['cobrar y recoger', { step: 'pick_up', paymentMethod: 'cash' }],
    ['recoger', { step: 'pick_up' }],
  ] as const)('«Soltar» falló y después sale bien %s', (_n, paso) => {
    toca(paso).ok()
    expect(intentos.courierStep('c1')).toBeNull()
    expect(intentos.courierCharge('c1')?.state).toBe('paymentMethod' in paso ? 'done' : undefined)
  })

  it.each([
    ['ya la recogió', { status: 'picked_up' }, true],
    ['ya está cobrada', { transportCollected: true }, true],
    ['sigue por recoger', {}, false],
  ])('«Soltar» falló y una pantalla lee que %s', (_n, leida, seVa) => {
    intentos.courierRead([vista(leida)], sessionEpoch())
    expect(intentos.courierStep('c1') == null).toBe(seVa)
  })

  it('también si lo lee la propia pregunta por el cobro, que no se olvida por eso', async () => {
    toca({ step: 'pick_up', paymentMethod: 'cash' }).failed(corte(), true)
    expect(intentos.courierStep('c1')).not.toBeNull()
    lee = async () => ({ data: { mine: true, order: vista({ status: 'picked_up' }) } })
    await intentos.reconcileCourierAttempts()
    await vi.waitFor(() => expect(intentos.courierStep('c1')).toBeNull())
    expect(intentos.courierCharge('c1')?.state).toBe('failed')
  })

  it.each([
    ['ya falló', 'failed', 0],
    ['ya falló, con la hora atrasada', 'failed', -10 * minuto],
    ['sigue en camino', 'sent', 0],
  ])('«Ya recogí» lento sale bien después de tocar «No se pudo», que %s: no lo borra', (_n, state, salto) => {
    const recojo = toca({ step: 'pick_up', paymentMethod: 'cash' })
    if (salto) mueveElReloj(salto)
    const reporte = toca({ step: 'fail', failReason: 'other' })
    if (state === 'failed') reporte.failed(negado('No se puede'), true)
    recojo.ok()
    expect(intentos.courierStep('c1')).toMatchObject({ step: 'fail', state })
  })

  it('«No se pudo» falló y ya está entregada', () => {
    toca({ step: 'fail', failReason: 'other' }).failed(negado('No se puede'), true)
    intentos.courierRead([vista({ status: 'picked_up' })], sessionEpoch())
    expect(intentos.courierStep('c1')).not.toBeNull()
    intentos.courierRead([vista({ status: 'delivered' })], sessionEpoch())
    expect(intentos.courierStep('c1')).toBeNull()
  })
})

describe('el cobro registrado y sin releer', () => {
  beforeEach(() => {
    lee = sinRed
    toca({ step: 'deliver', paymentMethod: 'cash' }).ok()
    expect(intentos.courierCharge('c1')?.state).toBe('done')
  })

  it('otro cobro que falla ni lo borra ni avisa', () => {
    toca({ step: 'deliver', paymentMethod: 'yape' }).failed(negado('No se puede'), true)
    expect(intentos.courierCharge('c1')?.state).toBe('done')
    expect(intentos.courierNotices()).toEqual([])
  })

  it('si la entrega ya no es suya se olvida: no queda nada que releer', async () => {
    lee = async () => {
      throw new ApiError({ type: 'x', title: 'x', status: 404, code: 'not_found', detail: 'x' })
    }
    await intentos.reconcileCourierAttempts()
    await vi.waitFor(() => expect(intentos.courierCharge('c1')).toBeNull())
  })

  it('una lectura vieja no pisa la que lo trajo cobrado', () => {
    const vieja = vista()
    intentos.courierRead(
      [vista({ transportCollected: true, paymentMethod: 'cash' })],
      sessionEpoch(),
    )
    toca({ step: 'fail', failReason: 'other' }).failed(negado('No se puede'), true)
    intentos.courierRead([vieja], sessionEpoch())
    expect(intentos.courierSeen('c1')?.paymentMethod).toBe('cash')
  })

  it('una lectura pedida en otra sesión no cuenta', () => {
    const deAntes = sessionEpoch()
    bindSessionOwner('driver-b')
    bindSessionOwner('driver-a')
    intentos.courierRead([vista({ transportCollected: true, paymentMethod: 'cash' })], deAntes)
    expect(intentos.courierSeen('c1')).toBeNull()
    expect(intentos.courierCharge('c1')?.state).toBe('done')
  })
})

describe('dos pestañas', () => {
  /** La otra pestaña: los mismos módulos, sin nada de la memoria de esta. */
  const otraPestana = async () => {
    vi.resetModules()
    const intentos = await import('@/lib/courier-attempts')
    const sesiones = await import('@/lib/session-scope')
    sesiones.bindSessionOwner('driver-a')
    return intentos
  }

  it.each([
    ['sale bien', true],
    ['no se sabe', false],
  ])('una lectura pedida antes de que el cobro terminara no lo niega (%s)', async (_n, bien) => {
    const A = await import('@/lib/courier-attempts')
    const orden = { ...fila } as never
    const envioA = A.startCourierAttempt(
      orden,
      { step: 'deliver', paymentMethod: 'cash' },
      'driver-a',
    )
    const B = await otraPestana()
    B.hasOpenCourierAttempts()
    B.courierNotices()
    // Lleva abierta de sobra: un «no» ya le valdría.
    pasan(46_000)
    const pedidas: ((v: unknown) => void)[] = []
    lee = () => new Promise((r) => pedidas.push(r))
    const pregunta = B.reconcileCourierAttempts()
    await vi.waitFor(() => expect(pedidas).toHaveLength(1))
    lee = sinRed
    if (bien) envioA.ok()
    else envioA.failed(corte(), true)
    pedidas[0]?.({ data: { mine: true, order: orden } })
    await pregunta
    expect(B.courierCharge('c1')?.state).toBe(bien ? 'done' : 'sent')
  })
})
