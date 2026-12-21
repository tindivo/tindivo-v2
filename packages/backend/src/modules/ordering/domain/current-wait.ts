/**
 * El plazo que corre sobre un pedido del cliente (capacidad `seguimiento`, CUS-TRK-005).
 *
 * Calca los cuatro bloques de `cancel_expired_prepay_orders` (migración 0287): cada `kind` es
 * el plazo tras el cual ese cron cancela el pedido, con el mismo estado, el mismo filtro y el
 * mismo instante de inicio. Así la app nunca promete más (ni menos) tiempo que la base.
 * Los minutos salen de `app_settings.timers` como los lee el SQL: con la clave ausente, los mismos respaldos del
 * `coalesce`; si `::int` no lee cualquiera de las cuatro claves, el cron no cancela nada y no hay plazo; con 0 o un
 * negativo, vence desde el inicio.
 */

import type { WaitKind } from '@tindivo/contracts'

export interface CurrentWait {
  kind: WaitKind
  /** Cuándo empezó a correr el plazo (UTC, ISO 8601 con `Z`). */
  startedAt: string
  /** Cuándo vence: `startedAt` más `totalMinutes` (UTC, ISO 8601 con `Z`). */
  deadlineAt: string
  totalMinutes: number
  /** Segundos que quedan al `now` dado; 0 si ya venció. */
  remainingSeconds: number
}

/** Lo mínimo del pedido que decide el plazo; los instantes tal como los entrega la base. */
export interface WaitOrder {
  status: string
  paymentIntent: string
  validationContext: string | null
  createdAt: string | null
  pendingAcceptanceAt: string | null
  awaitingPaymentAt: string | null
  validatingAt: string | null
  updatedAt: string | null
}

/** Las cuatro claves que el cron `cancel_expired_prepay_orders` (0287) convierte con `::int`. */
export const WAIT_TIMER_KEYS = [
  'acceptanceMinutes',
  'paymentMinutes',
  'validationMinutes',
  'prepayVerificationMinutes',
] as const
export type WaitTimerKey = (typeof WAIT_TIMER_KEYS)[number]

const TIMER_KEY: Record<WaitKind, WaitTimerKey> = {
  acceptance: 'acceptanceMinutes',
  payment: 'paymentMinutes',
  validation: 'validationMinutes',
  proof_review: 'prepayVerificationMinutes',
}

function kindOf(order: WaitOrder): WaitKind | null {
  switch (order.status) {
    case 'pending_acceptance':
      return 'acceptance'
    case 'awaiting_payment':
      return 'payment'
    case 'validando':
      // Bloque 4 del cron: comprobante en revisión (contexto `proof` o cualquier prepago).
      if (order.validationContext === 'proof' || order.paymentIntent === 'prepaid') {
        return 'proof_review'
      }
      // Bloque 3: validación humana del cliente, solo pago al recibir.
      if (order.validationContext === 'antifraud' || order.validationContext === null) {
        return 'validation'
      }
      return null
    default:
      return null
  }
}

/** `coalesce(primero, segundo)` de la base: el primero que exista; sin ninguno, `null`. */
function startOf(order: WaitOrder, kind: WaitKind): string | null {
  switch (kind) {
    case 'acceptance':
      return order.pendingAcceptanceAt ?? order.createdAt
    case 'payment':
      return order.awaitingPaymentAt ?? order.updatedAt
    case 'validation':
    case 'proof_review':
      return order.validatingAt ?? order.createdAt
  }
}

/**
 * Los respaldos de los `coalesce` de la 0287 (DECISIONS §10): lo que el cron aplica si la clave falta. Si cambia allí,
 * cambia aquí: se muestra el plazo que el servidor va a hacer cumplir.
 */
const FALLBACK_MINUTES: Record<WaitKind, number> = {
  acceptance: 5,
  payment: 15,
  validation: 5,
  proof_review: 10,
}

const INT4_MIN = -2_147_483_648
const INT4_MAX = 2_147_483_647

/** `isspace` de C en el servidor: solo los seis espacios ASCII (un espacio Unicode no cuenta). */
const isPgSpace = (c: string | undefined) =>
  c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r'

/**
 * `texto::int` de PostgreSQL 17 (`pg_strtoint32_safe`, `supabase/config.toml` fija `major_version = 17`): espacios
 * ASCII alrededor, `+` o `-`, y dígitos decimales o con prefijo `0x`, `0o` o `0b`; un `_` solo entre dígitos (tras el
 * prefijo, también delante del primero). Fuera de `int` o con otra forma, la base lanza un error: aquí, `null`.
 */
function pgTextToInt4(text: string): number | null {
  let i = 0
  while (isPgSpace(text[i])) i++
  let negative = false
  if (text[i] === '-') {
    negative = true
    i++
  } else if (text[i] === '+') {
    i++
  }
  let base = 10
  const prefix = text.slice(i, i + 2).toLowerCase()
  if (prefix === '0x') base = 16
  else if (prefix === '0o') base = 8
  else if (prefix === '0b') base = 2
  if (base !== 10) i += 2
  const digitOf = (c: string | undefined): number => {
    if (c === undefined) return -1
    // Solo dígitos ASCII (`isdigit`, `isxdigit`): un dígito de otra escritura no cuenta.
    const lower = '0123456789abcdef'.indexOf(c)
    const d = lower >= 0 ? lower : '0123456789ABCDEF'.indexOf(c)
    return d >= 0 && d < base ? d : -1
  }
  const firstDigit = i
  let magnitude = 0
  for (;;) {
    const d = digitOf(text[i])
    if (d >= 0) {
      magnitude = magnitude * base + d
      if (magnitude > -INT4_MIN) return null
      i++
    } else if (text[i] === '_') {
      if (base === 10 && i === firstDigit) return null
      i++
      if (digitOf(text[i]) < 0) return null
    } else {
      break
    }
  }
  if (i === firstDigit) return null
  while (isPgSpace(text[i])) i++
  if (i !== text.length) return null
  const n = negative ? -magnitude : magnitude
  // `-0` es 0, como en la base.
  return n < INT4_MIN || n > INT4_MAX ? null : n + 0
}

/**
 * Los cuatro plazos como los da `value->>clave` desde PostgREST (`readTimerSettings`): el TEXTO exacto que lee el
 * cron, o `null` si la clave falta, es un JSON `null` o `timers` no es un objeto. Nunca el JSON ya parseado:
 * `JSON.parse` convierte `8.0` en `8` y borra la forma que hace abortar al cron.
 */
export type WaitTimerTexts = Record<WaitTimerKey, string | null>

/**
 * `(timers ->> clave)::int` sobre el texto de `->>`. `undefined`: SQL `NULL` (vale el respaldo). `null`: la base
 * lanza un error. El tipo ya exige texto; si aun así llega otra cosa (un llamador que se salta los tipos), no se
 * adivina su forma y se trata como un error.
 */
function pgTimerInt(timers: WaitTimerTexts | null, key: WaitTimerKey): number | undefined | null {
  if (typeof timers !== 'object' || timers === null || Array.isArray(timers)) return undefined
  const value: unknown = timers[key]
  if (value === undefined || value === null) return undefined
  return typeof value === 'string' ? pgTextToInt4(value) : null
}

/**
 * Espejo de las cuatro asignaciones con que empieza el cron (0287, líneas 44–47):
 * `coalesce((v_timers ->> clave)::int, respaldo)` para las CUATRO claves, antes del primer bloque. Si `::int` falla
 * en cualquiera, la función entera aborta y no cancela ningún pedido: `null`. La clave ausente o `null` usa su
 * respaldo. Un 0 o un negativo sí se aplica (el pedido vence desde el inicio), así que se devuelve tal cual.
 */
export function waitMinutesOf(timers: WaitTimerTexts | null): Record<WaitKind, number> | null {
  const out = { ...FALLBACK_MINUTES }
  for (const k of Object.keys(TIMER_KEY) as WaitKind[]) {
    const n = pgTimerInt(timers, TIMER_KEY[k])
    if (n === null) return null
    if (n !== undefined) out[k] = n
  }
  return out
}

/**
 * `prepayTimers` de `GET /public/config`, el respaldo de las apps instaladas: los plazos de aceptación y de pago tal
 * como los aplica el cron. `null` si el cron abortaría (no cancela nada: no hay plazo que contar) o si alguno no es
 * un entero positivo (la app no sabe contar un plazo de 0 o negativo).
 */
export function prepayTimersFrom(
  timers: WaitTimerTexts | null,
): { acceptanceMinutes: number; paymentMinutes: number } | null {
  const minutes = waitMinutesOf(timers)
  if (minutes === null || minutes.acceptance <= 0 || minutes.payment <= 0) return null
  return { acceptanceMinutes: minutes.acceptance, paymentMinutes: minutes.payment }
}

/** `timers`: los textos de `->>` de las cuatro claves (`WaitTimerTexts`), o `null` si no hay fila. */
export function currentWaitOf(
  order: WaitOrder,
  timers: WaitTimerTexts | null,
  now: Date,
): CurrentWait | null {
  const kind = kindOf(order)
  if (kind === null) return null
  const totalMinutes = waitMinutesOf(timers)?.[kind] ?? null
  if (totalMinutes === null) return null
  const start = startOf(order, kind)
  if (start === null) return null
  const startMs = new Date(start).getTime()
  if (Number.isNaN(startMs)) return null
  const deadlineMs = startMs + totalMinutes * 60_000
  return {
    kind,
    startedAt: new Date(startMs).toISOString(),
    deadlineAt: new Date(deadlineMs).toISOString(),
    totalMinutes,
    remainingSeconds: Math.max(0, Math.ceil((deadlineMs - now.getTime()) / 1000)),
  }
}
