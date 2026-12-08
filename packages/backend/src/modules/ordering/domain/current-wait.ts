/**
 * El plazo que corre sobre un pedido del cliente (capacidad `seguimiento`, CUS-TRK-005).
 *
 * Calca los cuatro bloques de `cancel_expired_prepay_orders` (migración 0287): cada `kind` es
 * el plazo tras el cual ese cron cancela el pedido, con el mismo estado, el mismo filtro y el
 * mismo instante de inicio. Así la app nunca promete más (ni menos) tiempo que la base.
 * Los minutos salen de `app_settings.timers`; sin ajuste válido no se inventa un número
 * (el SQL cae a un respaldo; aquí `null`: la app no pinta nada).
 */

export type WaitKind = 'validation' | 'acceptance' | 'payment' | 'proof_review'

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

const TIMER_KEY: Record<WaitKind, string> = {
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

function minutesOf(timers: unknown, kind: WaitKind): number | null {
  if (typeof timers !== 'object' || timers === null) return null
  const value = (timers as Record<string, unknown>)[TIMER_KEY[kind]]
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

export function currentWaitOf(order: WaitOrder, timers: unknown, now: Date): CurrentWait | null {
  const kind = kindOf(order)
  if (kind === null) return null
  const totalMinutes = minutesOf(timers, kind)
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
