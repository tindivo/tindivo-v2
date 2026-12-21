import { describe, expect, it } from 'vitest'
import {
  currentWaitOf,
  prepayTimersFrom,
  type WaitOrder,
  type WaitTimerTexts,
  waitMinutesOf,
} from './current-wait'

/** Solo para simular un llamador que se salta los tipos: la función tampoco debe adivinar entonces. */
const asTexts = (t: unknown) => t as WaitTimerTexts | null

/**
 * Capacidad `seguimiento` (CUS-TRK-005): el servidor dice qué plazo corre y cuándo vence.
 * Calca los cuatro bloques de `cancel_expired_prepay_orders` (0287): lo que la app promete
 * es exactamente lo que el cron cancela.
 */

/** Como los da `value->>clave` desde PostgREST: el texto exacto que lee el cron, nunca el JSON ya parseado. */
const TIMERS = {
  acceptanceMinutes: '8',
  paymentMinutes: '15',
  validationMinutes: '8',
  prepayVerificationMinutes: '10',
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
 * Espejo de `cancel_expired_prepay_orders` (0287, líneas 44–47): al empezar, el cron convierte las CUATRO claves con
 * `coalesce((v_timers ->> clave)::int, respaldo)`. Una clave ausente o `null` cae al respaldo (DECISIONS §10). Si
 * cualquiera de las cuatro no la lee `::int` (texto, decimal, fuera de `int`), la función entera falla y no cancela
 * nada: no hay plazo que enseñar. Con 0 o un negativo el cron sí cancela (`inicio <= now() - n minutos`): vence desde
 * el inicio, y eso es lo que se enseña.
 */
describe('CA-T1-3 los minutos salen de timers como los lee el SQL de la 0287', () => {
  const orders = {
    acceptance: order({ status: 'pending_acceptance' }),
    payment: order({ status: 'awaiting_payment', paymentIntent: 'prepaid', awaitingPaymentAt: T0 }),
    validation: order({ status: 'validando', paymentIntent: 'pending_cash', validatingAt: T0 }),
    proof_review: order({ status: 'validando', paymentIntent: 'prepaid', validatingAt: T0 }),
  } as const
  type Kind = keyof typeof orders
  const KINDS = Object.keys(orders) as Kind[]
  const KEY: Record<Kind, string> = {
    acceptance: 'acceptanceMinutes',
    payment: 'paymentMinutes',
    validation: 'validationMinutes',
    proof_review: 'prepayVerificationMinutes',
  }
  const FALLBACK: Record<Kind, number> = {
    acceptance: 5,
    payment: 15,
    validation: 5,
    proof_review: 10,
  }
  const NOW = at(T0, 1)
  const label = (v: unknown) => (typeof v === 'string' ? JSON.stringify(v) : String(v))

  for (const kind of KINDS) {
    describe(`reloj ${kind} (${KEY[kind]})`, () => {
      const o = orders[kind]
      const key = KEY[kind]
      const waitWith = (value: unknown) => currentWaitOf(o, { ...TIMERS, [key]: value }, NOW)
      const expected = (minutes: number) => ({
        kind,
        startedAt: T0,
        deadlineAt: at(T0, minutes * 60).toISOString(),
        totalMinutes: minutes,
        remainingSeconds: Math.max(0, minutes * 60 - 1),
      })

      for (const timers of [undefined, null, {}, [], 'texto', { otraClave: 3 }]) {
        it(`timers = ${JSON.stringify(timers)} → respaldo ${FALLBACK[kind]}`, () => {
          expect(currentWaitOf(o, asTexts(timers), NOW)?.totalMinutes).toBe(FALLBACK[kind])
        })
      }

      it(`nulo → respaldo ${FALLBACK[kind]}, como el coalesce`, () => {
        expect(waitWith(null)).toEqual(expected(FALLBACK[kind]))
      })

      it(`ausente, con las otras tres legibles → respaldo ${FALLBACK[kind]}`, () => {
        const timers: Record<string, unknown> = { ...TIMERS }
        delete timers[key]
        expect(currentWaitOf(o, asTexts(timers), NOW)).toEqual(expected(FALLBACK[kind]))
      })

      for (const other of KINDS.filter((k) => k !== kind)) {
        // `'5.0'` y `'0.0'`: el texto que da `->>` de un número jsonb con escala (`5.0`); `::int` no lo lee.
        // `5`: un número ya parseado no es el texto de `->>` y no se adivina su forma.
        for (const bad of ['x', '7.5', '5.0', '0.0', '2147483648', 'true', 5]) {
          it(`otra clave inválida: ${KEY[other]} = ${label(bad)} → sin plazo (el cron falla antes de cancelar)`, () => {
            expect(currentWaitOf(o, { ...TIMERS, [KEY[other]]: bad }, NOW)).toBeNull()
          })
        }
      }

      for (const zero of ['0', '-0', ' +0 ', '00']) {
        it(`cero (${label(zero)}) → vence desde el inicio: queda 0`, () => {
          expect(waitWith(zero)).toEqual({
            kind,
            startedAt: T0,
            deadlineAt: T0,
            totalMinutes: 0,
            remainingSeconds: 0,
          })
        })
      }

      for (const negative of ['-3', ' -3']) {
        it(`negativo (${label(negative)}) → el fin cae antes del inicio y queda 0`, () => {
          expect(waitWith(negative)).toEqual({
            kind,
            startedAt: T0,
            deadlineAt: at(T0, -180).toISOString(),
            totalMinutes: -3,
            remainingSeconds: 0,
          })
        })
      }

      for (const [text, minutes] of [
        ['+8', 8],
        [' -2 ', -2],
        ['\t+12\n', 12],
        ['08', 8],
      ] as const) {
        it(`texto con signo o espacios (${label(text)}) → ${minutes}, igual que \`::int\``, () => {
          expect(waitWith(text)).toEqual(expected(minutes))
        })
      }

      for (const overflow of ['2147483648', '-2147483649', '99999999999']) {
        it(`desbordamiento (${label(overflow)}) → sin plazo`, () => {
          expect(waitWith(overflow)).toBeNull()
        })
      }

      for (const [edge, minutes] of [
        ['2147483647', 2147483647],
        ['-2147483648', -2147483648],
      ] as const) {
        it(`límite del int (${label(edge)}) → ${minutes}`, () => {
          expect(waitWith(edge)?.totalMinutes).toBe(minutes)
        })
      }

      for (const bad of [
        'x',
        '',
        '  ',
        '7.5',
        '8.0',
        '0.0',
        '1e2',
        'true',
        '{}',
        8,
        7.5,
        true,
        {},
        [],
      ]) {
        it(`su clave ilegible o que no es el texto de \`->>\` (${label(bad)}) → sin plazo`, () => {
          expect(waitWith(bad)).toBeNull()
        })
      }
    })
  }

  /**
   * `::int` de PostgreSQL 17 (`supabase/config.toml`, `major_version = 17`; `pg_strtoint32_safe`): espacios ASCII
   * alrededor, signo opcional, decimal con `_` entre dígitos y prefijos `0x`, `0o`, `0b`. Lo demás es un error.
   */
  const PG17: readonly (readonly [string, number | null])[] = [
    ['0x10', 16],
    ['0X1f', 31],
    ['-0x10', -16],
    ['0o17', 15],
    ['0b101', 5],
    ['0x_1', 1],
    ['1_000', 1000],
    ['0x', null],
    ['0x1_', null],
    ['0x__1', null],
    ['_1', null],
    ['1_', null],
    ['1__0', null],
    ['0b2', null],
    ['0o8', null],
    ['+-1', null],
    ['- 1', null],
    ['1 2', null],
    ['\u00a08', null],
    ['\u0668', null],
    ['\v\f8\r', 8],
    ['0x7FFFFFFF', 2147483647],
    ['0x80000000', null],
    ['-0x80000000', -2147483648],
  ]
  for (const [text, minutes] of PG17) {
    it(`acceptanceMinutes = ${JSON.stringify(text)} → ${minutes ?? 'sin plazo'}`, () => {
      const w = currentWaitOf(orders.acceptance, { ...TIMERS, acceptanceMinutes: text }, NOW)
      expect(w === null ? null : w.totalMinutes).toBe(minutes)
    })
  }

  /**
   * Revisión ajena de CAX-B-001: `{"acceptanceMinutes": 8.0}` en jsonb da `'8.0'` con `->>` y el cron aborta, pero
   * `JSON.parse` lo deja en `8`. Por eso se lee el texto de `->>` y un número ya parseado no vale.
   */
  it('`8.0` en jsonb (texto `8.0`) en la clave propia → sin plazo; el número `8` parseado, tampoco', () => {
    expect(
      currentWaitOf(orders.acceptance, { ...TIMERS, acceptanceMinutes: '8.0' }, NOW),
    ).toBeNull()
    expect(
      currentWaitOf(orders.acceptance, asTexts({ ...TIMERS, acceptanceMinutes: 8 }), NOW),
    ).toBeNull()
  })

  it('`5.0` en otra clave → sin plazo en los cuatro relojes', () => {
    for (const kind of KINDS) {
      expect(currentWaitOf(orders[kind], { ...TIMERS, paymentMinutes: '5.0' }, NOW)).toBeNull()
    }
  })

  it('`0.0` → sin plazo (no es un cero que el cron aplique: `::int` no lo lee)', () => {
    expect(
      currentWaitOf(orders.acceptance, { ...TIMERS, acceptanceMinutes: '0.0' }, NOW),
    ).toBeNull()
  })

  it('las demás claves legibles no cambian el plazo del reloj que corre', () => {
    expect(
      currentWaitOf(orders.acceptance, { ...TIMERS, paymentMinutes: '-4' }, at(T0, 10))
        ?.totalMinutes,
    ).toBe(8)
  })
})

/**
 * `prepayTimers` de `GET /public/config`: el respaldo de las apps instaladas. Lee las cuatro claves como el cron: si
 * él abortaría, `null` (la app no enseña ningún plazo); sin la clave, su respaldo. Solo salen plazos enteros
 * positivos, como hasta ahora.
 */
describe('prepayTimersFrom: los plazos del prepago para /public/config, como los lee el cron', () => {
  it('con las cuatro claves legibles, aceptación y pago', () => {
    expect(prepayTimersFrom(TIMERS)).toEqual({ acceptanceMinutes: 8, paymentMinutes: 15 })
  })
  it('sin fila o sin las claves, los respaldos del cron (5 y 15)', () => {
    expect(prepayTimersFrom(null)).toEqual({ acceptanceMinutes: 5, paymentMinutes: 15 })
    expect(prepayTimersFrom({ ...TIMERS, acceptanceMinutes: null })).toEqual({
      acceptanceMinutes: 5,
      paymentMinutes: 15,
    })
  })
  for (const [key, value] of [
    ['validationMinutes', 'x'],
    ['prepayVerificationMinutes', '5.0'],
    ['acceptanceMinutes', '8.0'],
    ['paymentMinutes', '2147483648'],
    ['acceptanceMinutes', 8],
  ] as const) {
    it(`${key} = ${JSON.stringify(value)}: el cron abortaría → null`, () => {
      expect(prepayTimersFrom({ ...TIMERS, [key]: value })).toBeNull()
    })
  }
  for (const value of ['0', '-3']) {
    it(`aceptación ${value}: no es un plazo que la app pueda contar → null`, () => {
      expect(prepayTimersFrom({ ...TIMERS, acceptanceMinutes: value })).toBeNull()
    })
  }
  it('el texto con signo se lee como `::int`', () => {
    expect(prepayTimersFrom({ ...TIMERS, paymentMinutes: ' +20 ' })).toEqual({
      acceptanceMinutes: 8,
      paymentMinutes: 20,
    })
  })
})

/**
 * Segunda revisión ajena, hallazgo C: el tipo es el de los textos de `->>`. Pasar el JSON parseado de
 * `app_settings.timers` (un número, o `unknown` sin leer) no compila: `pnpm type-check` falla si alguna de estas
 * líneas deja de ser un error de tipos.
 */
describe('hallazgo C: el JSON parseado no compila', () => {
  const parsed: unknown = { acceptanceMinutes: 8 }
  // Lo que da `JSON.parse` de `{"acceptanceMinutes": 8.0, …}`: un número donde va el texto de `->>`.
  const numbers = { ...TIMERS, acceptanceMinutes: 8 }
  it('currentWaitOf, waitMinutesOf y prepayTimersFrom solo aceptan los textos de `->>`', () => {
    // @ts-expect-error: un número parseado no es el texto de `->>`
    expect(currentWaitOf(order(), numbers, at(T0, 1))).toBeNull()
    // @ts-expect-error: el valor de `app_settings.timers` sin leer con `->>`
    expect(waitMinutesOf(parsed)).toBeNull()
    // @ts-expect-error: tampoco para el respaldo de /public/config
    expect(prepayTimersFrom(parsed)).toBeNull()
  })
})
