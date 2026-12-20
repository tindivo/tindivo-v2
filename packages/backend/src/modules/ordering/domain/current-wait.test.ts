import { describe, expect, it } from 'vitest'
import { currentWaitOf, type WaitOrder } from './current-wait'

/**
 * Capacidad `seguimiento` (CUS-TRK-005): el servidor dice qué plazo corre y cuándo vence.
 * Calca los cuatro bloques de `cancel_expired_prepay_orders` (0287): lo que la app promete
 * es exactamente lo que el cron cancela.
 */

const TIMERS = {
  acceptanceMinutes: 8,
  paymentMinutes: 15,
  validationMinutes: 8,
  prepayVerificationMinutes: 10,
}
const T0 = '2026-12-08T15:00:00.000Z'
const at = (isoStart: string, seconds: number): Date =>
  new Date(new Date(isoStart).getTime() + seconds * 1000)

function order(extra: Partial<WaitOrder> = {}): WaitOrder {
  return {
    status: 'pending_acceptance',
    paymentIntent: 'pending_cash',
    validationContext: null,
    createdAt: '2026-12-08T14:59:00.000Z',
    pendingAcceptanceAt: T0,
    awaitingPaymentAt: null,
    validatingAt: null,
    updatedAt: '2026-12-08T14:59:30.000Z',
    ...extra,
  }
}

const CASES = [
  { kind: 'acceptance', minutes: 8, order: order() },
  {
    kind: 'payment',
    minutes: 15,
    order: order({
      status: 'awaiting_payment',
      paymentIntent: 'prepaid',
      awaitingPaymentAt: T0,
      pendingAcceptanceAt: null,
    }),
  },
  {
    kind: 'validation',
    minutes: 8,
    order: order({ status: 'validando', paymentIntent: 'pending_yape', validatingAt: T0 }),
  },
  {
    kind: 'proof_review',
    minutes: 10,
    order: order({
      status: 'validando',
      paymentIntent: 'prepaid',
      validationContext: 'proof',
      validatingAt: T0,
    }),
  },
] as const

describe('CA-T1-1 el plazo que corre, con su fin y lo que queda', () => {
  for (const c of CASES) {
    it(`${c.kind}: a mitad del plazo queda la mitad`, () => {
      const half = (c.minutes * 60) / 2
      expect(currentWaitOf(c.order, TIMERS, at(T0, half))).toEqual({
        kind: c.kind,
        startedAt: T0,
        deadlineAt: at(T0, c.minutes * 60).toISOString(),
        totalMinutes: c.minutes,
        remainingSeconds: half,
      })
    })

    it(`${c.kind}: vencido queda en 0, justo al vencer y después`, () => {
      expect(currentWaitOf(c.order, TIMERS, at(T0, c.minutes * 60))?.remainingSeconds).toBe(0)
      expect(currentWaitOf(c.order, TIMERS, at(T0, c.minutes * 60 + 600))?.remainingSeconds).toBe(0)
    })
  }

  it('una fracción de segundo cuenta como un segundo que aún queda', () => {
    const now = new Date(new Date(T0).getTime() + 8 * 60_000 - 400)
    expect(currentWaitOf(order(), TIMERS, now)?.remainingSeconds).toBe(1)
  })

  it('el instante de la base con +00:00 sale en UTC con Z', () => {
    const o = order({ pendingAcceptanceAt: '2026-12-08T15:00:00+00:00' })
    expect(currentWaitOf(o, TIMERS, at(T0, 0))?.startedAt).toBe(T0)
  })
})

describe('el inicio de cada plazo, como el cron', () => {
  it('la aceptación cae a `createdAt` si falta `pendingAcceptanceAt`', () => {
    const w = currentWaitOf(order({ pendingAcceptanceAt: null }), TIMERS, at(T0, 0))
    expect(w?.startedAt).toBe('2026-12-08T14:59:00.000Z')
  })

  it('el pago cae a `updatedAt` si falta `awaitingPaymentAt`', () => {
    const o = order({
      status: 'awaiting_payment',
      paymentIntent: 'prepaid',
      awaitingPaymentAt: null,
    })
    expect(currentWaitOf(o, TIMERS, at(T0, 0))?.startedAt).toBe('2026-12-08T14:59:30.000Z')
  })

  it('la validación y la revisión caen a `createdAt` si falta `validatingAt`', () => {
    const v = order({ status: 'validando', paymentIntent: 'pending_cash', validatingAt: null })
    expect(currentWaitOf(v, TIMERS, at(T0, 0))?.startedAt).toBe('2026-12-08T14:59:00.000Z')
    const p = order({ status: 'validando', paymentIntent: 'prepaid', validatingAt: null })
    expect(currentWaitOf(p, TIMERS, at(T0, 0))?.startedAt).toBe('2026-12-08T14:59:00.000Z')
  })

  it('un contexto `antifraud` sigue siendo validación; solo `proof` o prepago es revisión', () => {
    const kindOf = (paymentIntent: string, validationContext: string | null) =>
      currentWaitOf(
        order({ status: 'validando', validatingAt: T0, paymentIntent, validationContext }),
        TIMERS,
        at(T0, 1),
      )?.kind
    expect(kindOf('pending_yape', 'antifraud')).toBe('validation')
    expect(kindOf('pending_cash', 'proof')).toBe('proof_review')
    expect(kindOf('prepaid', 'antifraud')).toBe('proof_review')
  })
})

/**
 * Manda el SQL, no la intuición: el bloque 4 de `cancel_expired_prepay_orders` (migración 0287) cancela por
 * `prepayVerificationMinutes` a todo `validando` de prepago, haya o no comprobante. Por eso el servidor dice
 * `proof_review` aunque todavía no haya captura; es la app la que decide cómo titularlo.
 */
describe('un prepago en `validando` sin comprobante (bloque 4 de la 0287)', () => {
  it('no es validación: cae en la revisión', () => {
    const w = currentWaitOf(
      order({
        status: 'validando',
        paymentIntent: 'prepaid',
        validationContext: null,
        validatingAt: T0,
      }),
      TIMERS,
      at(T0, 10),
    )
    expect(w?.kind).toBe('proof_review')
  })
})

describe('CA-T1-2 sin plazo que corra', () => {
  for (const status of ['confirmed', 'preparing', 'delivered', 'cancelled']) {
    it(`${status} no tiene plazo`, () => {
      expect(currentWaitOf(order({ status }), TIMERS, at(T0, 10))).toBeNull()
    })
  }

  it('un contexto de validación desconocido en pago al recibir no corre ningún plazo', () => {
    const o = order({
      status: 'validando',
      paymentIntent: 'pending_cash',
      validationContext: 'otro',
      validatingAt: T0,
    })
    expect(currentWaitOf(o, TIMERS, at(T0, 10))).toBeNull()
  })

  it('sin fecha de inicio válida no hay plazo', () => {
    const o = order({ pendingAcceptanceAt: null, createdAt: 'no es fecha' })
    expect(currentWaitOf(o, TIMERS, at(T0, 10))).toBeNull()
  })
})

/**
 * Espejo de los `coalesce((timers ->> clave)::int, respaldo)` de la 0287: lo que el cron hará cumplir es lo que se
 * muestra. Una clave ausente o `null` cae al respaldo del SQL (DECISIONS §10); un entero positivo, aunque llegue como
 * texto, vale; lo que `::int` no lee, o no es un plazo (0, negativo), no corre ninguno.
 */
describe('CA-T1-3 los minutos salen de timers como los lee el SQL de la 0287', () => {
  const fallbackOf = (kind: string) =>
    ({ acceptance: 5, payment: 15, validation: 5, proof_review: 10 })[kind] as number

  const orders = {
    acceptance: order({ status: 'pending_acceptance' }),
    payment: order({ status: 'awaiting_payment', paymentIntent: 'prepaid', awaitingPaymentAt: T0 }),
    validation: order({ status: 'validando', paymentIntent: 'pending_cash', validatingAt: T0 }),
    proof_review: order({ status: 'validando', paymentIntent: 'prepaid', validatingAt: T0 }),
  } as const

  for (const [kind, o] of Object.entries(orders)) {
    for (const timers of [undefined, null, {}, [], { otraClave: 3 }]) {
      it(`${kind}: timers = ${JSON.stringify(timers)} → respaldo ${fallbackOf(kind)}`, () => {
        expect(currentWaitOf(o, timers, at(T0, 1))?.totalMinutes).toBe(fallbackOf(kind))
      })
    }
  }

  it('la clave en null cae al respaldo, como el coalesce', () => {
    expect(
      currentWaitOf(orders.acceptance, { acceptanceMinutes: null }, at(T0, 1))?.totalMinutes,
    ).toBe(5)
  })

  it('un entero positivo como texto vale, igual que `::int`', () => {
    expect(
      currentWaitOf(orders.acceptance, { acceptanceMinutes: '8' }, at(T0, 1))?.totalMinutes,
    ).toBe(8)
    expect(
      currentWaitOf(orders.validation, { validationMinutes: ' 12 ' }, at(T0, 1))?.totalMinutes,
    ).toBe(12)
  })

  const unreadable: unknown[] = [
    'x',
    '',
    '7.5',
    '0',
    '-3',
    0,
    -3,
    7.5,
    true,
    {},
    [],
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]
  for (const value of unreadable) {
    it(`acceptanceMinutes = ${JSON.stringify(value)} → sin plazo (no se muestra uno que el SQL no aplicaría)`, () => {
      expect(currentWaitOf(orders.acceptance, { acceptanceMinutes: value }, at(T0, 1))).toBeNull()
    })
  }

  it('las demás claves no importan', () => {
    expect(
      currentWaitOf(orders.acceptance, { acceptanceMinutes: 8 }, at(T0, 10))?.totalMinutes,
    ).toBe(8)
  })
})
