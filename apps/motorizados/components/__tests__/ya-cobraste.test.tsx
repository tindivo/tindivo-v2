// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApiError, ApiHttpError } from '@tindivo/api-client'
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * «Si ya cobraste, no vuelvas a cobrar.»: el servidor negó una entrega que se cobra en la puerta y la pantalla vuelve a
 * ofrecer el cobro. En un pedido ya pagado, o en un «no apareció», la frase confundiría y no sale. En Entregas también
 * sale si no se sabe si el paso quedó: ahí no se guarda para reenviarlo, y la hoja ofrece el cobro igual.
 */

const FRASE = 'Si ya cobraste, no vuelvas a cobrar.'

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

const post = vi.fn<(path: string, body: unknown, key?: string) => Promise<unknown>>()
let pedido: () => Promise<unknown>
let entrega: Record<string, unknown>
vi.mock('@/lib/api', () => ({
  api: { get: async () => ({ data: { mine: true, order: entrega } }) },
  apiWithToken: () => ({
    post: (...a: [string, unknown, string?]) => post(...a),
    get: () => pedido(),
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

const { flushQueue, postTransition } = await import('@/lib/transitions')
const { resetDiscardedDeliveriesMemoryForTests } = await import('@/lib/discarded-deliveries')
const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { DiscardedDeliveriesNotice } = await import('../discarded-deliveries-notice')
const { CourierMineItem } = await import('../home/courier-section')
const { default: EntregaPage } = await import('@/app/entrega/[id]/page')

const problema = (status: number, detail: string) =>
  new ApiError({ type: 'about:blank', title: 'x', status, code: 'conflict', detail })
const responde = (order: Record<string, unknown>) => async () => ({
  data: { isPreview: false, order: { status: 'picked_up', paymentVerifiedAt: null, ...order } },
})
const aviso = () => screen.getByRole('alert').textContent

beforeEach(() => {
  localStorage.clear()
  post.mockReset()
  bindSessionOwner('driver-a')
})
afterEach(() => {
  cleanup()
  resetDiscardedDeliveriesMemoryForTests()
  resetSessionScopeForTests()
})

type Caso = [string, string, Record<string, unknown>, () => Promise<unknown>, boolean]
const EFECTIVO = { paymentReal: 'paid_cash' }
const YAPE = { paymentReal: 'paid_yape' }
const noEsSuyo = async () => {
  throw problema(404, 'No existe')
}
const CASOS: Caso[] = [
  ['en efectivo', 'deliver', EFECTIVO, responde({ paymentIntent: 'pending_cash' }), true],
  ['mixto', 'deliver', EFECTIVO, responde({ paymentIntent: 'pending_mixed' }), true],
  ['Yape sin confirmar', 'deliver', YAPE, responde({ paymentIntent: 'pending_yape' }), true],
  [
    'Yape que el negocio ya confirmó',
    'deliver',
    EFECTIVO,
    responde({ paymentIntent: 'pending_yape', paymentVerifiedAt: '2026-12-27T00:00:00Z' }),
    false,
  ],
  [
    'prepago',
    'deliver',
    { paymentReal: 'paid_prepaid' },
    responde({ paymentIntent: 'prepaid' }),
    false,
  ],
  [
    'ya entregado con otra forma de pago',
    'deliver',
    EFECTIVO,
    responde({ status: 'delivered', paymentIntent: 'pending_yape', paymentReal: 'paid_yape' }),
    true,
  ],
  ['que ya no es suyo, cobrado en efectivo', 'deliver', EFECTIVO, noEsSuyo, true],
  ['que ya no es suyo, prepago', 'deliver', { paymentReal: 'paid_prepaid' }, noEsSuyo, false],
  ['«no apareció»', 'no_show', {}, responde({ paymentIntent: 'pending_cash' }), false],
]

describe.each(CASOS)('comida, negada: %s', (_n, accion, params, order, sale) => {
  it.each(['directa', 'al reconectar'])('%s', async (via) => {
    pedido = order
    if (via === 'al reconectar') {
      post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await postTransition('ord-1', accion, params, { shortId: 'ABCD2345' })
      post.mockRejectedValueOnce(problema(409, 'Ya no se puede'))
      await flushQueue()
    } else {
      post.mockRejectedValueOnce(problema(409, 'Ya no se puede'))
      await postTransition('ord-1', accion, params, { shortId: 'ABCD2345' }).catch(() => {})
    }
    render(<DiscardedDeliveriesNotice />)
    expect(aviso()).toContain('#ABCD2345 no se registró: ')
    if (sale) expect(aviso()).toMatch(/[^.]\. Si ya cobraste, no vuelvas a cobrar\.$/)
    else expect(aviso()).not.toContain(FRASE)
  })
})

it('comida, pendiente: el aviso es el de siempre', async () => {
  post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await postTransition('ord-1', 'deliver', EFECTIVO, { shortId: 'ABCD2345' })
  render(<DiscardedDeliveriesNotice />)
  expect(aviso()).toContain('No vuelvas a cobrar.')
  expect(aviso()).not.toContain(FRASE)
})

const punto = (name: string) => ({
  name,
  phone: null,
  referenceText: `Casa de ${name}`,
  coordinates: { lat: -9.1, lng: -78.1 },
})
const courier = (extra: Record<string, unknown>) => ({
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
  ...extra,
})
const pantallas = {
  ficha: async () => {
    const params = Promise.resolve({ id: 'c1' })
    await act(async () => {
      render(
        <Suspense>
          <EntregaPage params={params} />
        </Suspense>,
      )
    })
    fireEvent.click(await screen.findByRole('button', { name: /^(Entregado|Ya recogí)$/ }))
  },
  tarjeta: async () => {
    const { container } = render(<CourierMineItem order={entrega as never} onChanged={() => {}} />)
    const card = container.querySelector('[data-swipe-card]') as HTMLElement
    fireEvent.pointerDown(card, { clientX: 0, clientY: 0, button: 0 })
    fireEvent.pointerMove(card, { clientX: 300, clientY: 0 })
    fireEvent.pointerUp(card, { clientX: 300, clientY: 0 })
    await act(async () => {})
  },
}

describe.each(['ficha', 'tarjeta'] as const)('Entregas, la hoja del cobro en la %s', (pantalla) => {
  const abre = async (extra: Record<string, unknown>) => {
    entrega = courier(extra)
    await pantallas[pantalla]()
  }
  const cobra = async (err: Error) => {
    post.mockRejectedValueOnce(err)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Efectivo/ }))
      await new Promise((r) => setTimeout(r, 20))
    })
    // El cobro se vuelve a ofrecer.
    expect(screen.getByRole('button', { name: /Efectivo/ })).toBeTruthy()
    return screen.getByRole('dialog').textContent
  }

  it.each([
    ['al entregar', {}],
    ['al recoger', { status: 'accepted', payer: 'origin' }],
  ])('negada %s: el motivo y la frase', async (_n, extra) => {
    await abre(extra)
    expect(await cobra(problema(409, 'La entrega cambió'))).toContain(`La entrega cambió. ${FRASE}`)
  })

  const SIN_GUARDAR = 'No se pudo guardar. Intenta de nuevo.'
  it.each([
    ['sin señal', new TypeError('Failed to fetch'), SIN_GUARDAR],
    ['sin respuesta a tiempo', new DOMException('Timeout', 'TimeoutError'), SIN_GUARDAR],
    ['con el servidor caído', problema(503, 'Caído'), 'Caído.'],
    ['con un 502 que no es de la API', new ApiHttpError('/x', 502), SIN_GUARDAR],
  ])('%s no se sabe si quedó: el texto de siempre y la frase', async (_n, err, texto) => {
    await abre({})
    expect(await cobra(err)).toContain(`${texto} ${FRASE}`)
  })
})

it.each([
  ['sin señal', new TypeError('Failed to fetch'), 'No se pudo guardar. Intenta de nuevo.'],
  ['con el servidor caído', problema(503, 'Caído'), 'Caído'],
  ['negado', problema(409, 'La entrega cambió'), 'La entrega cambió'],
])('Entregas, un paso que no lleva el cobro, %s: el texto no cambia', async (_n, err, texto) => {
  entrega = courier({ transportCollected: true })
  post.mockRejectedValueOnce(err)
  await pantallas.ficha()
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
  expect(post).toHaveBeenCalledWith(
    '/driver/courier-orders/c1/step',
    expect.not.objectContaining({ paymentMethod: expect.anything() }),
  )
  expect(screen.getByText(texto)).toBeTruthy()
  expect(document.body.textContent).not.toContain(FRASE)
})
