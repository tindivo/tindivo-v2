// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * M-1 (revisión de punta a punta, 2026-12-27): con la ficha abierta directa (recarga o aviso push) y sin señal, cerrar
 * el pedido navegaba al inicio, que no estaba en el teléfono: salía la página de error del navegador y el motorizado no
 * sabía que la entrega quedó guardada. La ficha, la cola y el aviso son los de verdad; se sustituyen la red y el router.
 */

const canal = { on: () => canal, subscribe: () => canal }
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'driver-a' }, access_token: 'tok-a' } },
      }),
    },
    channel: () => canal,
    removeChannel: async () => {},
  }),
}))
const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => null }))
vi.mock('@/lib/geo', () => ({ quickPosition: async () => ({}) }))
vi.mock('@/hooks/use-driver-orders', () => ({
  useDriverOrders: () => ({ hasOverdueAvailable: false, mySlots: 0 }),
}))
vi.mock('@/hooks/use-queue-lead', () => ({
  useDriverTimers: () => ({ queueLeadMinutes: 5, deliveryLateMinutes: 20, noShowWaitMinutes: 5 }),
}))

/** Lo que contesta cada parte de la red. La web (el inicio) y la API pueden fallar por separado. */
const red = {
  inicio: false as boolean | Promise<boolean>,
  api: false,
  envio: 0,
  estado: 'picked_up',
}
function detalle() {
  return {
    data: {
      order: {
        id: 'ord-1',
        shortId: 'ABCD2345',
        status: red.estado,
        source: 'web',
        paymentIntent: 'pending_cash',
        isManual: false,
        orderAmount: 20,
        deliveryFee: 5,
        cashAmount: null,
        yapeAmount: null,
        clientPaysWith: null,
        changeToGive: null,
        hasPaymentProof: false,
        paymentProofStatus: null,
        paymentVerifiedAt: null,
        createdAt: '2026-12-20T00:00:00Z',
        arrivedAtCustomerAt: '2026-12-20T00:15:00Z',
        deliveryCoordinatesLat: -9.1,
        deliveryCoordinatesLng: -78.1,
        customerName: 'Ana',
        customerPhone: null,
        items: [],
      },
      business: { name: 'Pollería' },
      items: [],
      isPreview: false,
    },
  }
}
const sinRed = () => new TypeError('Failed to fetch')
const enviados: string[] = []
vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
  const method = init.method ?? 'GET'
  if (method === 'HEAD') {
    if (!(await red.inicio)) throw sinRed()
    return new Response(null, { status: 200 })
  }
  if (method === 'GET') {
    if (!red.api) throw sinRed()
    return new Response(JSON.stringify(detalle()))
  }
  enviados.push((JSON.parse(String(init.body)) as { action: string }).action)
  if (!red.envio) throw sinRed()
  const status = red.envio
  return status === 200
    ? new Response('{"data":{}}')
    : new Response(
        JSON.stringify({ type: 'about:blank', title: 'x', status, code: 'x', detail: 'x' }),
        { status },
      )
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { resetDiscardedDeliveriesMemoryForTests } = await import('@/lib/discarded-deliveries')
const { peekAll } = await import('@/lib/offline-queue')
const { flushQueue } = await import('@/lib/transitions')
const { rememberOpened, resetGoHomeForTests } = await import('@/lib/go-home')
const { DiscardedDeliveriesNotice } = await import('@/components/discarded-deliveries-notice')
const { OfflineBanner } = await import('@/components/offline-banner')
const { default: PedidoPage } = await import('../[id]/page')

const PARAMS = Promise.resolve({ id: 'ord-1' })
const espera = () => act(() => new Promise((r) => setTimeout(r, 30)))

/** La ficha con el pedido ya cargado; después se corta la señal. */
async function abre(estado = 'picked_up') {
  red.estado = estado
  red.api = true
  await act(async () => {
    render(
      <>
        <OfflineBanner />
        <DiscardedDeliveriesNotice />
        <Suspense>
          <PedidoPage params={PARAMS} />
        </Suspense>
      </>,
    )
  })
  await screen.findAllByText(/Ana/)
  red.api = false
}

async function cierra(accion: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Pedido entregado' }))
  if (accion === 'deliver') {
    fireEvent.click(await screen.findByRole('button', { name: /Confirmar entrega/ }))
  } else {
    fireEvent.click(await screen.findByRole('button', { name: /El cliente no apareció/ }))
    const si = screen.getByRole('button', { name: 'Sí, el cliente no salió' }) as HTMLButtonElement
    await waitFor(() => expect(si.disabled).toBe(false))
    fireEvent.click(si)
  }
  await waitFor(() => expect(enviados).toContain(accion))
  await espera()
}
const navegaciones = () => [
  ...router.push.mock.calls,
  ...router.replace.mock.calls,
  ...router.back.mock.calls,
]
/** Todo botón que cobra, entrega o cierra, si se puede tocar. */
const cierres = () =>
  screen
    .queryAllByRole('button', { name: /entregado|Confirmar entrega|no apareció|no salió/i })
    .filter((b) => !(b as HTMLButtonElement).disabled)

const SIN_CONEXION = /Sin conexión. Reintentando…/

beforeEach(() => {
  localStorage.clear()
  enviados.length = 0
  Object.assign(red, { inicio: false, api: false, envio: 0 })
  vi.clearAllMocks()
  bindSessionOwner('driver-a')
})
afterEach(() => {
  cleanup()
  resetGoHomeForTests()
  resetDiscardedDeliveriesMemoryForTests()
  resetSessionScopeForTests()
})

describe('la ficha abierta directa, sin señal', () => {
  it.each([
    [
      'deliver',
      'Tu entrega de #ABCD2345 aún no se confirma. La app lo seguirá enviando. No vuelvas a cobrar.',
    ],
    ['no_show', 'Tu reporte de #ABCD2345 aún no se confirma. La app lo seguirá enviando.'],
  ])('«%s»: no navega; se queda con el aviso y sin cobrar ni cerrar otra vez', async (accion, aviso) => {
    await abre()
    await cierra(accion)

    expect(peekAll()).toEqual([expect.objectContaining({ action: accion })])
    expect(navegaciones()).toEqual([])
    expect(screen.getByRole('alert').textContent).toContain(aviso)
    expect(screen.getByText('Falta confirmar')).toBeTruthy()
    expect(cierres()).toEqual([])

    // «Volver al inicio» tampoco lo saca a la página de error.
    const volver = screen.getByText('Volver al inicio')
    expect(screen.queryByText(SIN_CONEXION)).toBeNull()
    expect(fireEvent.click(volver)).toBe(false)
    await espera()
    expect(navegaciones()).toEqual([])
    // Y se lo dice, aunque el teléfono crea que hay internet.
    expect(screen.getByText(SIN_CONEXION)).toBeTruthy()
  })

  it('al volver la señal va al inicio, como siempre', async () => {
    await abre()
    await cierra('deliver')
    expect(router.replace).not.toHaveBeenCalled()

    red.inicio = true
    act(() => void window.dispatchEvent(new Event('online')))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'))
  })

  it('se registró y aún no se puede ir al inicio: no ofrece cobrar otra vez hasta leer el pedido', async () => {
    await abre()
    await cierra('deliver')

    red.envio = 200
    await act(() => flushQueue())
    await espera()
    expect(peekAll()).toEqual([])
    expect(cierres()).toEqual([])

    red.estado = 'delivered'
    red.api = true
    await waitFor(() => expect(screen.queryByText('Falta confirmar')).toBeNull(), { timeout: 7000 })
    expect(cierres()).toEqual([])
  }, 10_000)
})

describe('si el servidor la niega, la ficha se queda para volver a registrar la entrega', () => {
  it('no salta al inicio al contestar la web, tampoco con la hoja de cobro abierta', async () => {
    await abre()
    // La comprobación de la web tarda; mientras, llega la negativa.
    let contesta: (ok: boolean) => void = () => {}
    red.inicio = new Promise((r) => {
      contesta = r
    })
    await cierra('deliver')
    red.envio = 409
    red.api = true
    await act(() => flushQueue())
    fireEvent.click(await screen.findByRole('button', { name: 'Pedido entregado' }))
    await screen.findByRole('dialog')

    await act(async () => contesta(true))
    act(() => void window.dispatchEvent(new Event('online')))
    await espera()
    expect(navegaciones()).toEqual([])
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('no se registró')
  })
})

describe('las otras dos salidas también se comprueban', () => {
  it('la flecha, con wifi sin internet: no navega y lo dice; con señal, va al inicio', async () => {
    await abre()
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
    await espera()
    expect(navegaciones()).toEqual([])
    expect(screen.getByText(SIN_CONEXION)).toBeTruthy()

    red.inicio = true
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'))
    expect(screen.queryByText(SIN_CONEXION)).toBeNull()
  })

  it('la entrega se registró y se fue la señal: consta entregada, y va al inicio cuando se puede', async () => {
    await abre()
    red.envio = 200
    await cierra('deliver')
    expect(navegaciones()).toEqual([])
    expect(cierres()).toEqual([])
    expect(screen.queryByText('Falta confirmar')).toBeNull()
    // Con lo que se cobró y la hora de ahora, no con lo planeado.
    expect(screen.getAllByText('Cobrado en efectivo').length).toBeGreaterThan(0)
    expect(document.body.textContent).not.toMatch(/Invalid/)

    red.inicio = true
    act(() => void window.dispatchEvent(new Event('online')))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'))
  })
})

describe('con el inicio a mano', () => {
  it('dos toques seguidos en la flecha vuelven atrás una sola vez', async () => {
    rememberOpened('ord-1')
    await abre()
    const flecha = screen.getByRole('button', { name: 'Volver' })
    fireEvent.click(flecha)
    fireEvent.click(flecha)
    await espera()
    fireEvent.click(flecha)
    await espera()
    expect(navegaciones()).toHaveLength(1)
    expect(router.back).toHaveBeenCalledTimes(1)
  })

  it('se abrió desde su tarjeta: vuelve al inicio, que sigue en el teléfono', async () => {
    rememberOpened('ord-1')
    await abre()
    await cierra('deliver')
    expect(router.back).toHaveBeenCalledTimes(1)
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('falla la API pero hay señal: va al inicio', async () => {
    red.inicio = true
    await abre()
    red.envio = 500
    await cierra('deliver')
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'))
  })
})

describe('lo que no cierra el pedido tampoco navega sin señal', () => {
  it('recoger: se queda en la ficha y sigue', async () => {
    await abre('waiting_at_restaurant')
    fireEvent.click(await screen.findByRole('button', { name: 'Ya recogí el pedido' }))
    await waitFor(() => expect(enviados).toEqual(['pickup']))
    await espera()
    expect(navegaciones()).toEqual([])
    expect(screen.getByRole('button', { name: 'Pedido entregado' })).toBeTruthy()
  })

  it('soltar: se queda en la ficha, con su aviso', async () => {
    await abre('heading_to_restaurant')
    fireEvent.click(await screen.findByRole('button', { name: 'Soltar pedido' }))
    const hoja = await screen.findByRole('dialog')
    const botones = [...hoja.querySelectorAll('button')]
    const motivo = botones.find((b) => /local|moto|lejos|tiempo|otro/i.test(b.textContent ?? ''))
    if (motivo) fireEvent.click(motivo)
    const soltar = [...hoja.querySelectorAll('button')].filter((b) =>
      /soltar/i.test(b.textContent ?? ''),
    )
    fireEvent.click(soltar.at(-1) as HTMLElement)
    await waitFor(() => expect(enviados).toEqual(['release']))
    await espera()
    expect(navegaciones()).toEqual([])
    expect(screen.getByRole('alert').textContent).toContain('quedó pendiente de enviar')
  })
})
