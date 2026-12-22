import { ApiError } from '@tindivo/api-client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * RIESGO-001 de la R2 de c9 (reproducción sin conexión): el motorizado entrega SIN SEÑAL con la pantalla vieja
 * («cobra») y registra efectivo; mientras tanto el negocio confirma el Yape. Al volver la señal la cola reenvía la
 * entrega vieja y el servidor la niega (0303: 409 `invalid_state_transition`, hint `payment_already_confirmed`).
 *
 * Lo que se amarra aquí, del lado de la app:
 *  - la entrega vieja se envía UNA sola vez al reconectar y se descarta: no se reintenta en bucle;
 *  - el optimista «entregado» se borra, así que el pedido vuelve a verse como está en el servidor (recogido);
 *  - la recuperación: con el detalle al día (`paymentVerifiedAt`) la hoja ya no ofrece cobrar y registra
 *    `paid_yape`; es la única entrega que el servidor acepta. Ningún otro método queda registrado.
 *
 * El lado del servidor (los dos órdenes de la carrera y el reenvío tras `delivered`) lo prueba
 * `apps/api/lib/__tests__/deliver-payment-guard.integration.test.ts` (G, H, I).
 */

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})
vi.stubGlobal('crypto', { randomUUID: () => `key-${Math.random().toString(16).slice(2)}` })

const post = vi.fn<(path: string, body: unknown, key?: string) => Promise<unknown>>()
vi.mock('../api', () => ({
  apiWithToken: () => ({
    post: (...a: [string, unknown, string?]) => post(...a),
    get: async () => ({ data: { isPreview: false, order: { status: 'picked_up' } } }),
  }),
}))
// La sesión de Supabase es la que tenga `session-scope` en cada momento (el token es el `user.id`): la cola firma
// con una lectura de sesión cuyo dueño coincide con el del elemento (D-005).
vi.mock('../supabase/client', async () => {
  const { sessionOwner } = await import('../session-scope')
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

const { flushQueue, postTransition } = await import('../transitions')
const { getOptimistic, peekAll } = await import('../offline-queue')
const { doorPayment, paymentRealForConfirmed, submitDecision } = await import(
  '../orders/door-payment'
)

const { listDiscardedDeliveries, resetDiscardedDeliveriesMemoryForTests } = await import(
  '../discarded-deliveries'
)
const { bindSessionOwner } = await import('../session-scope')

const ORDER = 'order-1'
const SHORT = 'ABCD2345'
const DETALLE_0303 = 'El restaurante ya confirmó el pago por Yape o Plin: entrega sin cobrar'

function rechazoDeGuardia() {
  return new ApiError({
    type: 'about:blank',
    title: 'invalid_state_transition',
    status: 409,
    code: 'invalid_state_transition',
    // El texto que manda de verdad el servidor: el `RAISE` de la 0303 viaja como `detail` (order-transition.ts →
    // DomainError → problem.ts). Si la 0303 cambia la frase, este mock tiene que cambiar con ella.
    detail: DETALLE_0303,
  })
}

beforeEach(() => {
  store.clear()
  post.mockReset()
  resetDiscardedDeliveriesMemoryForTests()
  // El aviso es de la cuenta con sesión (D-005): aquí, la del motorizado que encoló la entrega.
  bindSessionOwner('driver-a')
})

describe('RIESGO-001 · entrega vieja enviada sin conexión con el pago ya confirmado', () => {
  it('se envía una vez al reconectar, el servidor la niega, se descarta y el pedido vuelve a su estado real', async () => {
    // 1. Sin señal: la entrega con efectivo se encola y la UI avanza optimista.
    post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(
      await postTransition(ORDER, 'deliver', { paymentReal: 'paid_cash' }, { shortId: SHORT }),
    ).toBe('queued')
    expect(peekAll()).toHaveLength(1)
    expect(getOptimistic()[ORDER]).toBe('delivered')

    // 2. El negocio confirmó mientras tanto: al reconectar, el servidor niega la entrega vieja.
    post.mockRejectedValueOnce(rechazoDeGuardia())
    await flushQueue()

    expect(post).toHaveBeenCalledTimes(2)
    const [path, body, key] = post.mock.calls[1] ?? []
    expect(path).toBe(`/driver/orders/${ORDER}/transition`)
    expect(body).toEqual({ action: 'deliver', paymentReal: 'paid_cash' })
    // El reintento reusa la Idempotency-Key del intento sin señal.
    expect(key).toBe(post.mock.calls[0]?.[2])
    expect(peekAll()).toHaveLength(0)
    expect(getOptimistic()[ORDER]).toBeUndefined()

    // Ya no en silencio: la entrega descartada queda guardada, con el texto del servidor, para avisar al motorizado.
    expect(listDiscardedDeliveries()).toEqual([
      expect.objectContaining({ orderId: ORDER, shortId: SHORT, detail: DETALLE_0303 }),
    ])

    // Un segundo flush (otro 'online') no vuelve a mandar nada.
    await flushQueue()
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('recuperación: con el detalle al día la hoja no ofrece cobrar y la entrega se registra como Yape', async () => {
    post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await postTransition(ORDER, 'deliver', { paymentReal: 'paid_cash' })
    post.mockRejectedValueOnce(rechazoDeGuardia())
    await flushQueue()

    // Lo que la hoja vio antes (sin confirmar) y lo que trae el detalle releído tras volver la señal.
    const vista = doorPayment({ paymentIntent: 'pending_yape', paymentVerifiedAt: null })
    const alDia = doorPayment({
      paymentIntent: 'pending_yape',
      paymentVerifiedAt: '2026-12-20T01:00:00Z',
    })
    expect(vista.mode).toBe('collect')
    expect(alDia.mode).toBe('confirmed_by_business')
    // Si la hoja seguía con «cobra», el toque no envía: cambia a «no cobres» y pide otro toque.
    expect(submitDecision(vista, alDia)).toBe('switch_to_confirmed')
    // Con la hoja ya en «no cobres», envía la entrega confirmada.
    expect(submitDecision(alDia, alDia)).toBe('submit_confirmed')

    post.mockResolvedValueOnce({ data: { status: 'delivered' } })
    expect(await postTransition(ORDER, 'deliver', { paymentReal: paymentRealForConfirmed() })).toBe(
      'ok',
    )

    const entregas = post.mock.calls.filter(
      ([, b]) => (b as { action?: string }).action === 'deliver',
    )
    expect(entregas.map(([, b]) => (b as { paymentReal?: string }).paymentReal)).toEqual([
      'paid_cash', // sin señal: nunca llegó
      'paid_cash', // reenvío: negado por el servidor
      'paid_yape', // la única aceptada
    ])
    expect(peekAll()).toHaveLength(0)
    expect(getOptimistic()[ORDER]).toBeUndefined()
  })
})
