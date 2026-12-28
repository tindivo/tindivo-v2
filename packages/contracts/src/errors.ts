import { z } from 'zod'
import { PhoneTransferSchema } from './phone-security'

/**
 * Catálogo estable de códigos de error de negocio. Los clientes pueden ramificar
 * lógica sobre `code` (a diferencia de `status` HTTP, que es más grueso).
 */
export const API_ERROR_CODES = [
  'validation_error',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'idempotency_conflict',
  'rate_limited',
  'invalid_state_transition',
  'business_blocked',
  'order_not_cancellable',
  'payment_required',
  'client_upgrade_required',
  'internal_error',
] as const
export type ApiErrorCode = (typeof API_ERROR_CODES)[number]

/** Mapa de código de negocio -> status HTTP por defecto. */
export const ERROR_CODE_STATUS: Record<ApiErrorCode, number> = {
  validation_error: 422,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  idempotency_conflict: 409,
  rate_limited: 429,
  invalid_state_transition: 409,
  business_blocked: 403,
  order_not_cancellable: 409,
  payment_required: 402,
  client_upgrade_required: 426,
  internal_error: 500,
}

/**
 * `reason`: razón estable de un pedido rechazado, MIEMBRO DE EXTENSIÓN del Problem Details. No sustituye a `code`
 * (el `code` y el HTTP del rechazo no cambian): un cliente que no lo conoce lo ignora. Solo lo llevan los rechazos
 * de `POST /customer/orders` y `POST /customer/checkout/quote` que tienen una razón propia.
 */
export const PROBLEM_REASONS = [
  'account_blocked',
  'prepay_required',
  'item_unavailable',
  'business_unavailable',
  'out_of_coverage',
  'cash_amount_invalid',
  // PB-1 (0304): un pedido cancelado por el 2.º rechazo del comprobante sigue sin resolverse; va con `conflict` (409)
  // y con `blockingShortId`, el pedido que hay que resolver.
  'payment_blocked',
  // C1C-002 (0316): con `expectedTotal`, el total de ahora es otro. No se creó nada: se cotiza y se confirma otra vez. Va
  // con `conflict` (409).
  'total_changed',
] as const
export type ProblemReason = (typeof PROBLEM_REASONS)[number]

/** Detalle de un error de validación por campo. */
export const ValidationIssueSchema = z.object({
  field: z.string(),
  message: z.string(),
})
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>

/**
 * RFC 9457 Problem Details + extensiones Tindivo (`code`, `requestId`, `errors`).
 * Respuesta de error canónica de toda la API (`content-type: application/problem+json`).
 */
export const ProblemDetailsSchema = z.object({
  type: z.string().default('about:blank'),
  title: z.string(),
  status: z.number().int(),
  code: z.enum(API_ERROR_CODES),
  reason: z.enum(PROBLEM_REASONS).optional(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  requestId: z.string().optional(),
  errors: z.array(ValidationIssueSchema).optional(),
  transfer: PhoneTransferSchema.optional(),
  /**
   * Solo con `reason: payment_blocked`: el `short_id` del pedido cuyo pago rechazado bloquea pedir otro (PB-1, 0304).
   * Miembro de extensión: un cliente que no lo conoce lo ignora.
   */
  blockingShortId: z.string().optional(),
  /** El UUID de ese mismo pedido, para abrirlo. Solo si es de la cuenta que pide; puede faltar. */
  blockingOrderId: z.string().uuid().optional(),
  /**
   * Solo en el 409 de `POST /business/orders` que avisa de un pedido anterior sin clave (CAX-B-006): su `short_id`. Ese
   * envío no creó nada. El 409 de una clave que ya creó un pedido no lo lleva.
   */
  previousShortId: z.string().optional(),
})
export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>
