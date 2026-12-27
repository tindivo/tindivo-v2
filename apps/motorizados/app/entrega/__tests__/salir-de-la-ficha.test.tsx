// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * La ficha de Entregas al entregar, soltar o reportar, y su flecha: la misma salida segura que la de la comida (M-1).
 * El paso ya quedó registrado; si después no se puede ir al inicio, no puede volver a ofrecerse con el detalle viejo.
 */

const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => null }))
vi.mock('@/components/driver-toast', () => ({ notifyDriverSuccess: vi.fn() }))
const punto = (name: string) => ({
  name,
  phone: '999888777',
  referenceText: `Casa de ${name}`,
  coordinates: { lat: -9.1, lng: -78.1 },
})
let status = 'accepted'
vi.mock('@/lib/api', () => ({
  api: {
    get: async () => ({
      data: {
        mine: true,
        order: {
          id: 'c1',
          shortId: 'CCCC2345',
          status,
          requesterName: 'Rosa',
          origin: punto('Rosa'),
          destination: punto('Luis'),
          itemDescription: 'Un sobre',
          isFragile: false,
          driverNote: null,
          payer: 'origin',
          feeAmount: 5,
          transportCollected: status !== 'accepted',
          paymentMethod: null,
          createdAt: '2026-12-20T00:00:00Z',
          acceptedAt: '2026-12-20T00:05:00Z',
          acceptDeadline: null,
          deliveredAt: null,
        },
      },
    }),
  },
}))
const pasos: string[] = []
vi.mock('@/components/home/courier-steps', async (original) => ({
  ...(await original<typeof import('@/components/home/courier-steps')>()),
  sendStep: async (_o: unknown, body: { step: string }) => {
    pasos.push(body.step)
    return 'ok'
  },
  ProblemSheet: (p: { onRelease: () => void; onFail: (r: 'other') => void }) => (
    <div role="dialog" aria-label="No se pudo">
      <button type="button" onClick={() => p.onRelease()}>
        soltar
      </button>
      <button type="button" onClick={() => p.onFail('other')}>
        reportar
      </button>
    </div>
  ),
}))
let web = false
vi.stubGlobal('fetch', async () => {
  if (!web) throw new TypeError('Failed to fetch')
  return new Response(null, { status: 200 })
})

const { rememberOpened, resetGoHomeForTests } = await import('@/lib/go-home')
const { OfflineBanner } = await import('@/components/offline-banner')
const { default: EntregaPage } = await import('../[id]/page')

const PARAMS = Promise.resolve({ id: 'c1' })
const espera = () => act(() => new Promise((r) => setTimeout(r, 30)))
const boton = (name: string) => screen.getByRole('button', { name })
async function abre(estado: string) {
  status = estado
  await act(async () => {
    render(
      <>
        <OfflineBanner />
        <Suspense>
          <EntregaPage params={PARAMS} />
        </Suspense>
      </>,
    )
  })
  await screen.findAllByText(/Rosa/)
}
async function haz(paso: string) {
  if (paso === 'deliver') fireEvent.click(boton('Entregado'))
  else {
    fireEvent.click(boton('No se pudo'))
    fireEvent.click(boton(paso === 'release' ? 'soltar' : 'reportar'))
  }
  await espera()
  expect(pasos).toEqual([paso])
}
const navegaciones = () => [
  ...router.push.mock.calls,
  ...router.replace.mock.calls,
  ...router.back.mock.calls,
]

beforeEach(() => {
  web = false
  pasos.length = 0
  vi.clearAllMocks()
})
afterEach(() => {
  cleanup()
  resetGoHomeForTests()
})

describe.each([
  ['deliver', 'picked_up', 'Entregada'],
  ['release', 'accepted', 'Aceptar entrega'],
  ['fail', 'accepted', 'Esta entrega ya no está disponible'],
])('«%s» registrado', (paso, estado, seVe) => {
  it('sin señal para salir: se queda, sin ofrecer el paso otra vez, y sale al volver la señal', async () => {
    await abre(estado)
    await haz(paso)
    expect(navegaciones()).toEqual([])
    expect(screen.getAllByText(seVe).length).toBeGreaterThan(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    for (const otra of ['Entregado', 'Ya recogí', 'No se pudo']) {
      expect(screen.queryByRole('button', { name: otra })).toBeNull()
    }

    web = true
    act(() => void window.dispatchEvent(new Event('online')))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'))
  })

  it('abierta desde su tarjeta: vuelve al tablero sin red', async () => {
    rememberOpened('c1')
    await abre(estado)
    await haz(paso)
    expect(navegaciones()).toHaveLength(1)
    expect(router.back).toHaveBeenCalledTimes(1)
  })
})

describe('la flecha', () => {
  it('abierta directa y sin internet: no navega y lo dice; con señal, va al inicio', async () => {
    await abre('accepted')
    fireEvent.click(boton('Volver'))
    await espera()
    expect(navegaciones()).toEqual([])
    expect(screen.getByText(/Sin conexión. Reintentando…/)).toBeTruthy()

    web = true
    fireEvent.click(boton('Volver'))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'))
  })

  it('abierta desde el historial: vuelve al historial, también sin red', async () => {
    rememberOpened('c1', 'history')
    await abre('delivered')
    fireEvent.click(boton('Volver'))
    await espera()
    expect(router.back).toHaveBeenCalledTimes(1)
    expect(router.replace).not.toHaveBeenCalled()
  })
})
