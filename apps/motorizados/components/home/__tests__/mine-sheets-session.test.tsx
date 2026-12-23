// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Las hojas de «Míos» con un cambio de cuenta en medio (revisión ajena del lote D, puntos 2 y 3).
 *
 * - Punto 2: A confirma la entrega, entra B y la petición responde: B no ve el aviso «entregado · Cobraste S/ …» con
 *   el número y el importe del pedido de A.
 * - Punto 3: una lectura del detalle que salió con A y responde con B dentro no se muestra en la hoja.
 *
 * Corre la cola real (`transitions.ts` + `api.ts`); solo se simulan `fetch`, la sesión de Supabase y el formulario.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: sesionActual } }) },
  }),
}))

let alEnviar: () => Promise<Response> = async () => new Response('{"data":{}}')
const enviados: string[] = []
vi.stubGlobal('fetch', (url: string) => {
  enviados.push(url)
  return alEnviar()
})

type Lectura = { fresh: boolean; resolve: (v: unknown) => void }
let lecturas: Lectura[] = []
vi.mock('@/lib/orders/detail-cache', () => ({
  fetchOrderDetail: (_id: string, opts: { fresh?: boolean } = {}) =>
    new Promise((resolve) => {
      lecturas.push({ fresh: Boolean(opts.fresh), resolve })
    }),
  invalidateOrderDetail: vi.fn(),
}))

const notifyDriverSuccess = vi.fn()
vi.mock('@/components/driver-toast', () => ({
  notifyDriverSuccess: (m: string) => notifyDriverSuccess(m),
}))
vi.mock('@/lib/sound', () => ({ createDriverAudioTrigger: () => () => {} }))

/** El formulario de cobro, reducido a lo que importa aquí: qué pedido pinta y qué pide. */
vi.mock('@/components/order/order-sheets', () => ({
  OrderSheets: (p: {
    detail: { order: { shortId: string; customerName: string } }
    onAct: (a: string, params: Record<string, unknown>) => Promise<boolean>
    onReload: () => Promise<void>
  }) => (
    <div role="dialog" aria-label="Hoja del pedido">
      <span>
        #{p.detail.order.shortId} {p.detail.order.customerName}
      </span>
      <button type="button" onClick={() => void p.onAct('deliver', { paymentReal: 'paid_cash' })}>
        entregar
      </button>
      <button type="button" onClick={() => void p.onReload().catch(() => {})}>
        recargar
      </button>
    </div>
  ),
}))

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { peekAll } = await import('@/lib/offline-queue')
const { MineSheets } = await import('../mine-sheets')

function detalle(shortId: string, customerName: string) {
  return {
    order: {
      id: 'ord-1',
      shortId,
      customerName,
      status: 'picked_up',
      arrivedAtCustomerAt: '2026-12-20T00:15:00Z',
      isManual: false,
      paymentIntent: 'pending_cash',
      orderAmount: 20,
      deliveryFee: 5,
      cashAmount: null,
    },
    business: { name: 'Pollería' },
  }
}
const DE_A = /AAAA2345|Ana|S\//

function entraDirecto(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}

function hojaDeCobro() {
  return render(
    <MineSheets
      target={{ orderId: 'ord-1', intent: 'cobrar' }}
      now={Date.parse('2026-12-20T00:20:00Z')}
      onClose={vi.fn()}
      onChanged={async () => {}}
    />,
  )
}

beforeEach(() => {
  localStorage.clear()
  lecturas = []
  enviados.length = 0
  notifyDriverSuccess.mockClear()
  alEnviar = async () => new Response('{"data":{}}')
  resetSessionScopeForTests()
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('punto 2 · el éxito de A no se le muestra a B', () => {
  it.each([
    ['responde bien', async () => new Response('{"data":{}}')],
    ['falla por red (se encola)', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)('A confirma, entra B directamente y la petición %s: B no ve el número ni el importe', async (_caso, respuesta) => {
    entraDirecto('driver-a')
    hojaDeCobro()
    await act(async () => lecturas[0]?.resolve(detalle('AAAA2345', 'Ana')))
    expect(screen.getByRole('dialog').textContent).toContain('AAAA2345')

    let soltar: () => void = () => {}
    alEnviar = () =>
      new Promise<Response>((res, rej) => {
        soltar = () => {
          respuesta().then(res, rej)
        }
      })
    fireEvent.click(screen.getByRole('button', { name: 'entregar' }))
    await vi.waitFor(() => expect(enviados).toHaveLength(1))

    act(() => entraDirecto('driver-b'))
    await act(async () => soltar())
    await act(async () => {})

    expect(notifyDriverSuccess).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toMatch(DE_A)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(peekAll().every((i) => i.ownerId === 'driver-a')).toBe(true)
  })
})

describe('punto 3 · una lectura del detalle que salió con A no se muestra con B', () => {
  it('al abrir la hoja: la lectura de A responde con B dentro y no se pinta', async () => {
    entraDirecto('driver-a')
    hojaDeCobro()
    expect(lecturas).toHaveLength(1)

    act(() => entraDirecto('driver-b'))
    await act(async () => lecturas[0]?.resolve(detalle('AAAA2345', 'Ana')))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.textContent).not.toMatch(DE_A)
  })

  it('al releer con la hoja abierta: la relectura de A responde con B dentro y no se pinta', async () => {
    entraDirecto('driver-a')
    hojaDeCobro()
    await act(async () => lecturas[0]?.resolve(detalle('AAAA2345', 'Ana')))
    fireEvent.click(screen.getByRole('button', { name: 'recargar' }))
    expect(lecturas[1]?.fresh).toBe(true)

    act(() => entraDirecto('driver-b'))
    await act(async () => lecturas[1]?.resolve(detalle('AAAA2345', 'Ana')))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.textContent).not.toMatch(DE_A)
  })
})

describe('revisión ajena, segunda pasada, punto 3 · la hoja abierta se cierra al cambiar de cuenta', () => {
  it('con el detalle de A ya pintado y nada en vuelo, entra B: la hoja se cierra y se olvida', async () => {
    entraDirecto('driver-a')
    const onClose = vi.fn()
    render(
      <MineSheets
        target={{ orderId: 'ord-1', intent: 'cobrar' }}
        now={Date.parse('2026-12-20T00:20:00Z')}
        onClose={onClose}
        onChanged={async () => {}}
      />,
    )
    await act(async () => lecturas[0]?.resolve(detalle('AAAA2345', 'Ana')))
    expect(screen.getByRole('dialog').textContent).toContain('AAAA2345')

    act(() => entraDirecto('driver-b'))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.textContent).not.toMatch(DE_A)
    expect(onClose).toHaveBeenCalled()
  })
})
