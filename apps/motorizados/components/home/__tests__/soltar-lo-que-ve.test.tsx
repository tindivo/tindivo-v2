// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/**
 * D-R2-3: el «soltar» viaja con lo que el motorizado veía al tocarlo, para que el servidor rechace el que llega después
 * de lo que hizo a continuación. Con el `transitions.ts`, la cola y la hoja de verdad: solo se sustituye la red.
 */

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'driver-a' }, access_token: 'tok-a' } },
      }),
    },
  }),
}))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => null }))
vi.mock('@/components/driver-toast', () => ({ notifyDriverSuccess: vi.fn() }))

const TOMADO = '2026-12-26T20:15:30.123456+00:00'
let estado = 'heading_to_restaurant'
let sinRed: string[] = []
let responde: (action: string) => Promise<Response> | Response = () => new Response('{"data":{}}')
let lecturas = 0
const enviados: Record<string, unknown>[] = []
vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
  if ((init.method ?? 'GET') === 'GET') {
    lecturas++
    const order = { id: 'order-1', shortId: 'ABCD2345', status: estado, headingAt: TOMADO }
    return new Response(JSON.stringify({ data: { order, isPreview: false } }))
  }
  const body = JSON.parse(String(init.body)) as { action: string }
  if (sinRed.includes(body.action)) throw new TypeError('Failed to fetch')
  enviados.push(body)
  return responde(body.action)
})

const { bindSessionOwner } = await import('@/lib/session-scope')
const { flushQueue, postTransition } = await import('@/lib/transitions')
const { invalidateOrderDetail } = await import('@/lib/orders/detail-cache')
const { MineSheets } = await import('../mine-sheets')

const onClose = vi.fn()
const onChanged = vi.fn(async () => {})
const bandeja = (abierta: boolean) => (
  <MineSheets
    target={abierta ? { orderId: 'order-1', intent: 'soltar' } : null}
    now={0}
    onClose={onClose}
    onChanged={onChanged}
  />
)
async function confirma() {
  fireEvent.click(await screen.findByText('Emergencia personal'))
  fireEvent.click(screen.getByText('Sí, soltar pedido'))
}
const suelta = (visto: Record<string, unknown>) => ({
  action: 'release',
  reason: 'emergencia',
  ...visto,
})

beforeEach(() => {
  localStorage.clear()
  bindSessionOwner('driver-a')
  invalidateOrderDetail('order-1')
  estado = 'heading_to_restaurant'
  sinRed = []
  responde = () => new Response('{"data":{}}')
  lecturas = 0
  enviados.length = 0
  vi.clearAllMocks()
})
afterEach(cleanup)

it.each([
  'heading_to_restaurant',
  'waiting_at_restaurant',
])('manda el paso que ve (%s) y cuándo lo tomó', async (status) => {
  estado = status
  render(bandeja(true))
  await confirma()
  await waitFor(() => expect(onChanged).toHaveBeenCalled())
  expect(enviados).toEqual([suelta({ expectedStatus: status, expectedHeadingAt: TOMADO })])
})

it('sin señal queda guardado con lo que veía entonces, y así sale después', async () => {
  sinRed = ['release']
  render(bandeja(true))
  await confirma()
  await waitFor(() => expect(onChanged).toHaveBeenCalled())
  sinRed = []
  estado = 'waiting_at_restaurant'
  await flushQueue()
  expect(enviados).toEqual([
    suelta({ expectedStatus: 'heading_to_restaurant', expectedHeadingAt: TOMADO }),
  ])
})

it('ya tocó «Llegué» y sigue en la cola: para él está en el local, aunque el servidor no lo sepa', async () => {
  sinRed = ['arrived']
  await postTransition('order-1', 'arrived')
  render(bandeja(true))
  await confirma()
  await waitFor(() => expect(onChanged).toHaveBeenCalled())
  expect(enviados).toEqual([
    suelta({ expectedStatus: 'waiting_at_restaurant', expectedHeadingAt: TOMADO }),
  ])
})

it('ya tocó «Llegué» y aún viaja: lo mismo', async () => {
  let llega: () => void = () => {}
  responde = (action) =>
    action === 'arrived'
      ? new Promise((r) => {
          llega = () => r(new Response('{"data":{}}'))
        })
      : new Response('{"data":{}}')
  const llegue = postTransition('order-1', 'arrived')
  render(bandeja(true))
  await confirma()
  await waitFor(() => expect(enviados).toHaveLength(2))
  expect(enviados[1]).toMatchObject({ expectedStatus: 'waiting_at_restaurant' })
  llega()
  await llegue
})

it('el servidor lo rechaza porque el pedido cambió: se dice, y al abrir la hoja otra vez se lee de nuevo', async () => {
  const detail = 'Este pedido cambió y sigue a tu cargo. Suéltalo otra vez si aún quieres.'
  responde = () =>
    new Response(
      JSON.stringify({
        type: 'about:blank',
        title: 'x',
        status: 409,
        code: 'invalid_state_transition',
        detail,
      }),
      { status: 409 },
    )
  const vista = render(bandeja(true))
  await confirma()
  await screen.findByText(detail)
  expect(lecturas).toBe(1)
  vista.rerender(bandeja(false))
  estado = 'waiting_at_restaurant'
  responde = () => new Response('{"data":{}}')
  vista.rerender(bandeja(true))
  await confirma()
  await waitFor(() => expect(enviados).toHaveLength(2))
  expect(lecturas).toBe(2)
  expect(enviados[1]).toMatchObject({ expectedStatus: 'waiting_at_restaurant' })
})
