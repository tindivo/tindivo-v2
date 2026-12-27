// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Revisión ajena de CAX-D-004: el cobro no puede desaparecer porque la pantalla que lo envió ya no esté. Con las dos
 * pantallas que cierran un pedido (las hojas de «Míos» y la ficha), la cola y el aviso de verdad; solo se sustituye la red.
 */

const canal = { on: () => canal, subscribe: () => canal }
const PEDIDO = {
  id: 'ord-1',
  shortId: 'ABCD2345',
  status: 'picked_up',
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
  arrivedAtCustomerAt: '2026-12-20T00:15:00Z',
  deliveryCoordinatesLat: -9.1,
  deliveryCoordinatesLng: -78.1,
  customerName: 'Ana',
  customerPhone: null,
  items: [],
}
const FILA = {
  id: 'ord-1',
  short_id: 'ABCD2345',
  status: 'picked_up',
  source: 'web',
  customer_name: 'Ana',
  order_amount: '20',
  delivery_fee: '5',
  payment_intent: 'pending_cash',
  payment_verified_at: null,
  driver_id: 'drv-a',
  business_id: 'b1',
  created_at: '2026-12-20T00:00:00Z',
  picked_up_at: '2026-12-20T00:10:00Z',
  arrived_at_customer_at: '2026-12-20T00:15:00Z',
  estimated_ready_at: null,
}
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'driver-a' }, access_token: 'tok-a' } },
      }),
    },
    from: (tabla: string) =>
      tabla === 'orders'
        ? { select: () => ({ order: () => ({ limit: async () => ({ data: [FILA] }) }) }) }
        : { select: () => ({ maybeSingle: async () => ({ data: { id: 'drv-a' } }) }) },
    rpc: async () => ({ data: [] }),
    channel: () => canal,
    removeChannel: async () => {},
  }),
}))
const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => null }))
const celebra = vi.fn()
vi.mock('@/components/driver-toast', () => ({ notifyDriverSuccess: (m: string) => celebra(m) }))
vi.mock('@/hooks/use-team', () => ({
  useTeam: () => ({ receivedRequests: [] }),
  getTransferRemaining: () => null,
}))
vi.mock('@/hooks/use-queue-lead', () => ({
  useDriverTimers: () => ({ queueLeadMinutes: 5, deliveryLateMinutes: 20, noShowWaitMinutes: 5 }),
}))
window.matchMedia = ((q: string) => ({
  matches: true,
  media: q,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia

type Envio = { action: string; key: string | null; responde: (status: number | 'sin red') => void }
const envios: Envio[] = []
vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
  if ((init.method ?? 'GET') === 'GET') {
    return new Response(
      JSON.stringify({
        data: { order: PEDIDO, business: { name: 'Pollería' }, items: [], isPreview: false },
      }),
    )
  }
  const { action } = JSON.parse(String(init.body)) as { action: string }
  return new Promise<Response>((resolve, reject) => {
    envios.push({
      action,
      key: new Headers(init.headers).get('idempotency-key'),
      responde: (status) => {
        if (status === 'sin red') return reject(new TypeError('Failed to fetch'))
        if (status === 200) return resolve(new Response('{"data":{}}'))
        const problema = { type: 'about:blank', title: 'x', status, code: 'x', detail: 'Ya no se' }
        resolve(new Response(JSON.stringify(problema), { status }))
      },
    })
  })
})

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { resetDiscardedDeliveriesMemoryForTests } = await import('@/lib/discarded-deliveries')
const { invalidateOrderDetail } = await import('@/lib/orders/detail-cache')
const { peekAll } = await import('@/lib/offline-queue')
const { flushQueue, postTransition } = await import('@/lib/transitions')
const { useDriverOrders } = await import('@/hooks/use-driver-orders')
const { DiscardedDeliveriesNotice } = await import('@/components/discarded-deliveries-notice')
const { MineSheets } = await import('@/components/home/mine-sheets')
const { MineTab } = await import('@/components/home/mine-tab')
const { default: PedidoPage } = await import('@/app/pedido/[id]/page')

const NOW = Date.parse('2026-12-20T00:30:00Z')
const PARAMS = Promise.resolve({ id: 'ord-1' })

const pantallas = {
  'las hojas de «Míos»': () => (
    <MineSheets
      target={{ orderId: 'ord-1', intent: 'cobrar' }}
      now={NOW}
      onClose={() => {}}
      onChanged={async () => {}}
    />
  ),
  'la ficha': () => <PedidoPage params={PARAMS} />,
}
type Pantalla = keyof typeof pantallas
/** La app: la pantalla y, por encima de todas, el aviso (vive en el layout raíz). */
function App({ pantalla }: { pantalla: Pantalla | null }) {
  return (
    <>
      <DiscardedDeliveriesNotice />
      <Suspense>{pantalla && pantallas[pantalla]()}</Suspense>
    </>
  )
}

async function abre(pantalla: Pantalla) {
  let vista = {} as ReturnType<typeof render>
  await act(async () => {
    vista = render(<App pantalla={pantalla} />)
  })
  if (pantalla === 'la ficha') {
    fireEvent.click(await screen.findByRole('button', { name: 'Pedido entregado' }))
  }
  await screen.findByRole('dialog')
  return { sale: () => vista.rerender(<App pantalla={null} />) }
}
async function cierra(accion: string) {
  if (accion === 'deliver') {
    fireEvent.click(screen.getByRole('button', { name: /Confirmar entrega/ }))
  } else {
    fireEvent.click(screen.getByRole('button', { name: /El cliente no apareció/ }))
    const si = screen.getByRole('button', { name: 'Sí, el cliente no salió' }) as HTMLButtonElement
    await waitFor(() => expect(si.disabled).toBe(false))
    fireEvent.click(si)
  }
  await waitFor(() => expect(envios).toHaveLength(1))
}
async function responde(status: number | 'sin red', i = 0) {
  await act(async () => {
    envios[i]?.responde(status)
    await new Promise((r) => setTimeout(r, 20))
  })
}
const aviso = () => screen.getByRole('alert').textContent

beforeEach(() => {
  localStorage.clear()
  envios.length = 0
  vi.clearAllMocks()
  invalidateOrderDetail('ord-1')
  bindSessionOwner('driver-a')
})
afterEach(() => {
  cleanup()
  resetDiscardedDeliveriesMemoryForTests()
  resetSessionScopeForTests()
})

const CASOS = (Object.keys(pantallas) as Pantalla[]).flatMap((p) =>
  ['deliver', 'no_show'].map((accion) => [p, accion] as const),
)

describe.each(CASOS)('%s · «%s»', (pantalla, accion) => {
  it.each([
    500,
    401,
    'sin red',
  ] as const)('contesta %s: queda pendiente, no se celebra, y la cola la envía una vez con su clave', async (status) => {
    await abre(pantalla)
    await cierra(accion)
    await responde(status)

    expect(peekAll()).toHaveLength(1)
    expect(aviso()).toContain(
      accion === 'deliver'
        ? 'Tu entrega de #ABCD2345 aún no se confirma. La app lo seguirá enviando. No vuelvas a cobrar.'
        : 'Tu reporte de #ABCD2345 aún no se confirma. La app lo seguirá enviando.',
    )
    expect(celebra).not.toHaveBeenCalled()

    const vaciado = flushQueue()
    await waitFor(() => expect(envios).toHaveLength(2))
    await responde(200, 1)
    await vaciado
    expect(envios[1]).toMatchObject({ action: accion, key: envios[0]?.key })
    expect(peekAll()).toEqual([])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    500, 401,
  ])('sale de la pantalla y luego contesta %i: sigue guardada y se ve pendiente', async (status) => {
    const app = await abre(pantalla)
    await cierra(accion)
    app.sale()
    await responde(status)
    expect(peekAll()).toEqual([expect.objectContaining({ action: accion, key: envios[0]?.key })])
    expect(aviso()).toMatch(/aún no se confirma/)
  })

  it('sale de la pantalla y luego la niega (409): queda el aviso con el motivo', async () => {
    const app = await abre(pantalla)
    await cierra(accion)
    app.sale()
    await responde(409)
    expect(peekAll()).toEqual([])
    expect(aviso()).toMatch(/#ABCD2345 no se registró: Ya no se/)
  })

  it('la niega con la pantalla abierta: el motivo se dice una sola vez, y al registrarse otra se va', async () => {
    await abre(pantalla)
    await cierra(accion)
    await responde(409)
    expect(document.body.textContent?.match(/Ya no se/g)).toHaveLength(1)
    const otra = postTransition('ord-1', accion, {}, { shortId: 'ABCD2345' })
    await waitFor(() => expect(envios).toHaveLength(2))
    await responde(200, 1)
    expect(await otra).toBe('ok')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('mientras una viaja o está pendiente, no se ofrece cerrar otra vez', () => {
  function Bandeja() {
    const board = useDriverOrders(NOW)
    return (
      <MineTab
        mine={board.mine}
        loading={board.loading}
        now={NOW}
        onChanged={board.refetch}
        courier={[]}
        onCourierChanged={() => {}}
      />
    )
  }

  it('«Míos», con la entrega en el aire: la tarjeta dice que se está enviando y no tiene gesto', async () => {
    const vista = render(<Bandeja />)
    await waitFor(() => expect(vista.container.querySelector('[data-swipe-card]')).not.toBeNull())
    let fin: Promise<unknown> = Promise.resolve()
    await act(async () => {
      fin = postTransition('ord-1', 'deliver', {}, { shortId: 'ABCD2345' })
    })
    expect(vista.container.querySelector('[data-swipe-card]')).toBeNull()
    expect(screen.getByRole('status').textContent).toMatch(/Enviando/)
    // La niega: se puede volver a registrar la entrega.
    await waitFor(() => expect(envios).toHaveLength(1))
    fin.catch(() => {})
    await responde(409)
    expect(vista.container.querySelector('[data-swipe-card]')).not.toBeNull()
  })

  it('la ficha, con la entrega en el aire desde otra pantalla: no ofrece ni entregar ni «no apareció»', async () => {
    let fin: Promise<unknown> = Promise.resolve()
    fin = postTransition('ord-1', 'deliver', {}, { shortId: 'ABCD2345' })
    fin.catch(() => {})
    await act(async () => {
      render(<App pantalla="la ficha" />)
    })
    const boton = await screen.findByRole('button', { name: 'Enviando…' })
    expect((boton as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Pedido entregado' })).toBeNull()
    const noVino = screen.getByRole('button', { name: /no apareció/ }) as HTMLButtonElement
    expect(noVino.disabled).toBe(true)
    await responde(409)
    await screen.findByRole('button', { name: 'Pedido entregado' })
  })

  it.each([
    'deliver',
    'no_show',
  ])('la ficha, con «%s» pendiente en la cola: dice que falta confirmar, no que ya está hecha', async (accion) => {
    const fin = postTransition('ord-1', accion, {}, { shortId: 'ABCD2345' })
    await waitFor(() => expect(envios).toHaveLength(1))
    await responde('sin red')
    await fin
    await act(async () => {
      render(<App pantalla="la ficha" />)
    })
    await screen.findByText('Falta confirmar')
    expect(screen.queryByText(/ya no está disponible/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pedido entregado' })).toBeNull()
  })
})
