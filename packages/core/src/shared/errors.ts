import type { ApiErrorCode, ProblemReason } from '@tindivo/contracts'

/** Error base del dominio. `code` mapea al catálogo de errores de la API (RFC 9457). */
export class DomainError extends Error {
  readonly code: ApiErrorCode
  /** Razón estable opcional (miembro de extensión del Problem Details); no cambia `code` ni el HTTP. */
  readonly reason?: ProblemReason
  constructor(message: string, code: ApiErrorCode, reason?: ProblemReason) {
    super(message)
    this.name = this.constructor.name
    this.code = code
    if (reason !== undefined) this.reason = reason
  }
}

/**
 * PB-1 (0304): la cuenta tiene un pedido cancelado por el 2.º rechazo del comprobante sin resolver y no puede crear
 * otro. 409 `conflict` con `reason: payment_blocked`; [blockingShortId] es el pedido que hay que resolver
 * y [blockingOrderId] su UUID, solo si es de la cuenta que pide.
 */
export class PaymentBlockedError extends DomainError {
  readonly blockingShortId: string
  readonly blockingOrderId?: string
  constructor(blockingShortId: string, blockingOrderId?: string) {
    super(
      `No puedes hacer un pedido nuevo hasta que se resuelva el caso de pago del pedido #${blockingShortId}.`,
      'conflict',
      'payment_blocked',
    )
    this.blockingShortId = blockingShortId
    if (blockingOrderId !== undefined) this.blockingOrderId = blockingOrderId
  }
}

export class InvalidStateTransitionError extends DomainError {
  constructor(from: string, to: string) {
    super(`Transición de estado inválida: ${from} → ${to}`, 'invalid_state_transition')
  }
}

export class OrderNotCancellableError extends DomainError {
  constructor(detail = 'El pedido no se puede cancelar en este estado') {
    super(detail, 'order_not_cancellable')
  }
}

export class InvalidShortIdError extends DomainError {
  constructor(value: string) {
    super(`short_id inválido: ${value}`, 'validation_error')
  }
}

export class CommissionConfigError extends DomainError {
  constructor(detail: string) {
    super(detail, 'internal_error')
  }
}
