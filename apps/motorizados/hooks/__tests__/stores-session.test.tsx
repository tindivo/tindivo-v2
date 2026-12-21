// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-005, R3 de Codex (camino de la bandeja), y la causa raíz detrás de las tres rondas: en el mismo navegador se pasa
 * de A a B sin pasar por «sin sesión», y lo de A sobrevive en los stores de módulo o en una lectura que sigue en vuelo.
 *
 * Cada store ligado a la cuenta se prueba igual, SIN desmontar a quien lo lee (el remontaje del layout es otra
 * defensa y tiene su propia prueba):
 *
 * 1. A ve sus datos;
 * 2. sale otra lectura de A, que se queda en vuelo;
 * 3. entra B directamente: los datos de A desaparecen en ese mismo instante y el store carga los de B;
 * 4. la lectura de A responde después: no se publica.
 *
 * Corren los stores reales y `api.ts`; se simulan Supabase y `fetch`.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesionActual: Sesion = null

/** Una lectura que espera a que la prueba la resuelva, con la cuenta que la pidió. */
type Pendiente<T> = { de: string | null; resolve: (v: T) => void }
const lecturasOrders: Pendiente<{ data: unknown[] | null; error: unknown }>[] = []
const quien = () => sesionActual?.user.id ?? null

const canal = { on: () => canal, subscribe: () => canal }
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({ data: { session: sesionActual } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    realtime: { setAuth: () => {} },
    channel: () => canal,
    removeChannel: async () => {},
    rpc: async () => ({ data: [] }),
    from: (tabla: string) => {
      if (tabla === 'drivers') {
        const de = quien()
        return {
          select: () => ({
            maybeSingle: async () => ({
              data: de ? { id: `drv-${de}`, full_name: de === 'a' ? 'Andrés A' : 'Beto B' } : null,
            }),
          }),
        }
      }
      // orders
      const de = quien()
      return {
        select: () => ({
          order: () => ({
            limit: () =>
              new Promise((resolve) => {
                lecturasOrders.push({ de, resolve })
              }),
          }),
        }),
      }
    },
  }),
}))

/** Las lecturas de la API, por ruta, con la cuenta que firmó. */
const lecturasApi: { path: string; de: string | null; resolve: (r: Response) => void }[] = []
vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
  const auth = new Headers(init.headers).get('authorization')
  return new Promise<Response>((resolve) => {
    lecturasApi.push({
      path: new URL(url).pathname.replace('/api/v1', ''),
      de: auth ? auth.replace('Bearer tok-', '') : null,
      resolve,
    })
  })
})
const json = (data: unknown) => new Response(JSON.stringify({ data }))
const pendientesDe = (path: string) => lecturasApi.filter((l) => l.path === path)

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { useDriverOrders, useDriverName } = await import('../use-driver-orders')
const { useTeam } = await import('../use-team')
const { useAvailability } = await import('../use-availability')
const { useCashSummary } = await import('@/features/efectivo/hooks/use-cash-summary')
const { useCourierDebt } = await import('@/features/deuda-tindivo/hooks/use-courier-debt')

function entra(id: string) {
  sesionActual = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}

const NOW = Date.parse('2026-12-20T00:20:00Z')
function pedidoDeA() {
  return {
    id: 'o1',
    short_id: 'AAAA2345',
    status: 'picked_up',
    customer_name: 'Ana',
    delivery_reference: 'Casa verde',
    order_amount: '20.00',
    delivery_fee: '5.00',
    driver_id: 'drv-a',
    business_id: 'b1',
    created_at: '2026-12-20T00:00:00Z',
  }
}
const deA = (v: unknown) =>
  /Ana|AAAA2345|Casa verde|Andrés|drv-a|Pollería de A|S\/ 20/.test(JSON.stringify(v))

beforeEach(() => {
  lecturasOrders.length = 0
  lecturasApi.length = 0
  sesionActual = null
  resetSessionScopeForTests()
})
afterEach(() => {
  cleanup()
})

describe('D-005 · la bandeja (store de pedidos) no le enseña a B nada de A', () => {
  it('A ve su bandeja, sale otra lectura de A, entra B directamente y esa lectura responde después', async () => {
    entra('a')
    const board = renderHook(() => ({ b: useDriverOrders(NOW), name: useDriverName() }))
    await vi.waitFor(() => expect(lecturasOrders).toHaveLength(1))
    await act(async () => lecturasOrders[0]?.resolve({ data: [pedidoDeA()], error: null }))
    await vi.waitFor(() => expect(board.result.current.name).toBe('Andrés A'))
    expect(board.result.current.b.mine.map((o) => o.customer_name)).toEqual(['Ana'])

    // Otra lectura de A en vuelo (el poll, el realtime o volver a la pestaña).
    act(() => void board.result.current.b.refetch())
    expect(lecturasOrders).toHaveLength(2)

    act(() => entra('b'))
    // En ese mismo instante: nada de A, y de vuelta a «todavía no sé».
    expect(deA(board.result.current)).toBe(false)
    expect(board.result.current.b.loading).toBe(true)
    expect(board.result.current.b.myDriverId).toBeNull()

    // El store carga la identidad de B sin esperar a que nadie se remonte.
    await vi.waitFor(() => expect(board.result.current.name).toBe('Beto B'))
    expect(board.result.current.b.myDriverId).toBe('drv-b')

    // La lectura de A responde ahora: no se publica.
    await act(async () => lecturasOrders[1]?.resolve({ data: [pedidoDeA()], error: null }))
    expect(deA(board.result.current)).toBe(false)

    // Y la de B sí.
    const deB = lecturasOrders.find((l) => l.de === 'b')
    expect(deB).toBeDefined()
    await act(async () => deB?.resolve({ data: [], error: null }))
    expect(board.result.current.b.loading).toBe(false)
    expect(deA(board.result.current)).toBe(false)
  })

  it('un error de una lectura de A que llega con B dentro tampoco se publica', async () => {
    entra('a')
    const board = renderHook(() => useDriverOrders(NOW))
    await vi.waitFor(() => expect(lecturasOrders).toHaveLength(1))
    act(() => entra('b'))
    await act(async () => lecturasOrders[0]?.resolve({ data: null, error: { message: 'x' } }))
    // Sigue en «todavía no sé» para B: el error era de A.
    expect(board.result.current.lastSyncOk).toBe(true)
    expect(board.result.current.loading).toBe(true)
  })
})

describe('D-005 · los demás stores de la cuenta', () => {
  it('equipo: las solicitudes de A no le llegan a B', async () => {
    entra('a')
    const team = renderHook(() => useTeam())
    await vi.waitFor(() => expect(pendientesDe('/driver/team')).toHaveLength(1))
    const deEquipoA = {
      teamOrders: [{ orderId: 'o1', shortId: 'AAAA2345', status: 'picked_up', total: 20 }],
      sentRequests: [],
      receivedRequests: [],
    }
    await act(async () => pendientesDe('/driver/team')[0]?.resolve(json(deEquipoA)))
    expect(deA(team.result.current.teamOrders)).toBe(true)

    act(() => void team.result.current.refresh())
    await vi.waitFor(() => expect(pendientesDe('/driver/team')).toHaveLength(2))
    expect(pendientesDe('/driver/team')[1]?.de).toBe('a')
    act(() => entra('b'))
    expect(deA(team.result.current)).toBe(false)
    expect(team.result.current.loading).toBe(true)

    await act(async () => pendientesDe('/driver/team')[1]?.resolve(json(deEquipoA)))
    expect(deA(team.result.current)).toBe(false)

    await vi.waitFor(() =>
      expect(pendientesDe('/driver/team').some((l) => l.de === 'b')).toBe(true),
    )
  })

  it('disponibilidad: el estado de A no se le enseña a B', async () => {
    entra('a')
    const av = renderHook(() => useAvailability())
    await vi.waitFor(() => expect(pendientesDe('/driver/availability')).toHaveLength(1))
    await act(async () =>
      pendientesDe('/driver/availability')[0]?.resolve(
        json({ available: true, withinSchedule: true }),
      ),
    )
    expect(av.result.current.available).toBe(true)

    act(() => void av.result.current.refresh())
    await vi.waitFor(() => expect(pendientesDe('/driver/availability')).toHaveLength(2))
    expect(pendientesDe('/driver/availability')[1]?.de).toBe('a')
    act(() => entra('b'))
    expect(av.result.current.available).toBe(false)
    expect(av.result.current.loading).toBe(true)

    await act(async () =>
      pendientesDe('/driver/availability')[1]?.resolve(
        json({ available: true, withinSchedule: true }),
      ),
    )
    expect(av.result.current.available).toBe(false)
    await vi.waitFor(() =>
      expect(pendientesDe('/driver/availability').some((l) => l.de === 'b')).toBe(true),
    )
  })

  it('efectivo: lo que A debe a cada local no se le enseña a B', async () => {
    entra('a')
    const cash = renderHook(() => useCashSummary())
    await vi.waitFor(() => expect(pendientesDe('/driver/cash-settlements')).toHaveLength(1))
    const deCajaA = { businesses: [{ businessId: 'b1', businessName: 'Pollería de A' }] }
    await act(async () => pendientesDe('/driver/cash-settlements')[0]?.resolve(json(deCajaA)))
    expect(deA(cash.result.current.businesses)).toBe(true)

    act(() => cash.result.current.reload())
    await vi.waitFor(() => expect(pendientesDe('/driver/cash-settlements')).toHaveLength(2))
    expect(pendientesDe('/driver/cash-settlements')[1]?.de).toBe('a')
    act(() => entra('b'))
    expect(deA(cash.result.current)).toBe(false)
    expect(cash.result.current.loading).toBe(true)

    await act(async () => pendientesDe('/driver/cash-settlements')[1]?.resolve(json(deCajaA)))
    expect(deA(cash.result.current)).toBe(false)
    await vi.waitFor(() =>
      expect(pendientesDe('/driver/cash-settlements').some((l) => l.de === 'b')).toBe(true),
    )
  })

  it('deuda de Entregas: lo que A debe no se le enseña a B', async () => {
    entra('a')
    const debt = renderHook(() => useCourierDebt())
    await vi.waitFor(() => expect(pendientesDe('/driver/courier-debt')).toHaveLength(1))
    const deDeudaA = { items: [{ id: 'c1', shortId: 'AAAA2345', feeAmount: 20 }] }
    await act(async () => pendientesDe('/driver/courier-debt')[0]?.resolve(json(deDeudaA)))
    expect(deA(debt.result.current.items)).toBe(true)

    act(() => void debt.result.current.reload())
    await vi.waitFor(() => expect(pendientesDe('/driver/courier-debt')).toHaveLength(2))
    expect(pendientesDe('/driver/courier-debt')[1]?.de).toBe('a')
    act(() => entra('b'))
    expect(deA(debt.result.current)).toBe(false)
    expect(debt.result.current.loading).toBe(true)

    await act(async () => pendientesDe('/driver/courier-debt')[1]?.resolve(json(deDeudaA)))
    expect(deA(debt.result.current)).toBe(false)
    await vi.waitFor(() =>
      expect(pendientesDe('/driver/courier-debt').some((l) => l.de === 'b')).toBe(true),
    )
  })
})
