/**
 * Ejecuta los cuatro despertadores de los plazos del pedido con un `step` falso y un cliente de servicio simulado
 * (decisión de Fable, 2026-12-20). Fija, en cada uno:
 *   - la secuencia de pasos `resolve-deadline` → `*-window` → `expire-if-still-*`;
 *   - que el paso final llama a `cancel_expired_prepay_orders` (y a nada más);
 *   - la salida temprana con `TIMERS_UNREADABLE`, sin dormir, si el cron abortaría;
 *   - que con 0 ms no se llama a `step.sleep` (`timeStr(0)` de inngest 4.5.0 da `""`);
 *   - y en la validación, que `isProof` duerme el plazo de `proof_review`.
 * Sin base y sin el servidor de Inngest.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Texts = Record<string, string | null>
const state: {
  timers: Texts | null
  order: Record<string, unknown> | null
  rpcs: unknown[][]
} = { timers: null, order: null, rpcs: [] }

vi.mock('../../supabase/service', () => ({
  createServiceClient: () => ({
    from(table: string) {
      const result =
        table === 'app_settings'
          ? { data: state.timers === null ? null : { value: {}, ...state.timers }, error: null }
          : { data: state.order, error: null }
      const builder = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => result,
        single: async () => result,
      }
      return builder
    },
    rpc: async (...args: unknown[]) => {
      state.rpcs.push(args)
      return { data: 1, error: null }
    },
  }),
}))

import {
  orderAcceptanceTimeout,
  orderPaymentTimeout,
  orderPrepayTimeout,
  orderValidationTimeout,
} from '../functions'

type Handler = (ctx: unknown) => Promise<unknown>

/** Corre el handler con un `step` falso que anota cada paso y cada `sleep`. */
async function run(fn: unknown, data: Record<string, unknown> = { orderId: 'o-1' }) {
  const ids: string[] = []
  const sleeps: [string, unknown][] = []
  const step = {
    run: async (id: string, body: () => Promise<unknown>) => {
      ids.push(id)
      return body()
    },
    sleep: async (id: string, ms: unknown) => {
      ids.push(id)
      sleeps.push([id, ms])
    },
  }
  const result = await (fn as { fn: Handler }).fn({ event: { data }, step })
  return { ids, sleeps, result }
}

const TEXTS: Texts = {
  acceptanceMinutes: '8',
  paymentMinutes: '15',
  validationMinutes: '6',
  prepayVerificationMinutes: '10',
}
const MIN = 60_000
const TIMERS_UNREADABLE = { expired: false, reason: 'timers_unreadable' }
const SWEEP = [['cancel_expired_prepay_orders']]

const CASES = [
  {
    name: 'orderAcceptanceTimeout',
    fn: orderAcceptanceTimeout,
    key: 'acceptanceMinutes',
    window: 'acceptance-window',
    final: 'expire-if-still-pending',
    ms: 8 * MIN,
  },
  {
    name: 'orderValidationTimeout (validación humana)',
    fn: orderValidationTimeout,
    key: 'validationMinutes',
    window: 'validation-window',
    final: 'expire-if-still-validando',
    ms: 6 * MIN,
  },
  {
    name: 'orderPaymentTimeout',
    fn: orderPaymentTimeout,
    key: 'paymentMinutes',
    window: 'payment-window',
    final: 'expire-if-still-awaiting-payment',
    ms: 15 * MIN,
  },
  {
    name: 'orderPrepayTimeout (legacy, revisión del comprobante)',
    fn: orderPrepayTimeout,
    key: 'prepayVerificationMinutes',
    window: 'prepay-window',
    final: 'expire-if-still-validando',
    ms: 10 * MIN,
  },
] as const

describe('despertadores de los plazos del pedido', () => {
  beforeEach(() => {
    state.timers = { ...TEXTS }
    state.order = { payment_intent: 'pending_cash', validation_context: 'antifraud' }
    state.rpcs = []
  })

  for (const c of CASES) {
    describe(c.name, () => {
      it('duerme su plazo y despierta al barrido del cron', async () => {
        const { ids, sleeps, result } = await run(c.fn)
        expect(ids).toEqual(['resolve-deadline', c.window, c.final])
        expect(sleeps).toEqual([[c.window, c.ms]])
        expect(state.rpcs).toEqual(SWEEP)
        expect(result).toEqual({ cancelled: 1 })
      })

      it('si el cron abortaría (una clave ilegible), termina sin dormir ni barrer', async () => {
        state.timers = { ...TEXTS, validationMinutes: 'x' }
        const { ids, sleeps, result } = await run(c.fn)
        expect(result).toEqual(TIMERS_UNREADABLE)
        expect(ids).toEqual(['resolve-deadline'])
        expect(sleeps).toEqual([])
        expect(state.rpcs).toEqual([])
      })

      it('con un plazo de 0 no llama a step.sleep y barre enseguida', async () => {
        state.timers = { ...TEXTS, [c.key]: '0' }
        const { ids, sleeps } = await run(c.fn)
        expect(sleeps).toEqual([])
        expect(ids).toEqual(['resolve-deadline', c.final])
        expect(state.rpcs).toEqual(SWEEP)
      })

      it('con un plazo negativo tampoco duerme', async () => {
        state.timers = { ...TEXTS, [c.key]: '-3' }
        const { sleeps } = await run(c.fn)
        expect(sleeps).toEqual([])
        expect(state.rpcs).toEqual(SWEEP)
      })
    })
  }

  describe('orderValidationTimeout: qué reloj duerme', () => {
    it.each([
      ['contexto `proof`', { payment_intent: 'pending_cash', validation_context: 'proof' }],
      ['prepago', { payment_intent: 'prepaid', validation_context: 'antifraud' }],
    ])('%s → el plazo de proof_review (prepayVerificationMinutes)', async (_caso, order) => {
      state.order = order
      const { sleeps } = await run(orderValidationTimeout)
      expect(sleeps).toEqual([['validation-window', 10 * MIN]])
      expect(state.rpcs).toEqual(SWEEP)
    })

    it('validación humana → validationMinutes', async () => {
      const { sleeps } = await run(orderValidationTimeout)
      expect(sleeps).toEqual([['validation-window', 6 * MIN]])
    })
  })
})
