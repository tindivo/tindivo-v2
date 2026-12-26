import {
  type ApiErrorCode,
  ERROR_CODE_STATUS,
  type ProblemDetails,
  type ProblemReason,
  type ValidationIssue,
} from '@tindivo/contracts'
import { DomainError, PaymentBlockedError } from '@tindivo/core'
import { ZodError } from 'zod'
import { createLogger } from '../shared/logger'
import { corsHeaders } from './cors'

const logger = createLogger({ module: 'http' })

// node-library no trae los tipos DOM; este es el mismo que usa `Response`.
type HeadersInit = NonNullable<ConstructorParameters<typeof Headers>[0]>

interface ProblemOptions {
  detail?: string | undefined
  title?: string | undefined
  errors?: ValidationIssue[] | undefined
  requestId?: string | undefined
  headers?: HeadersInit | undefined
  transfer?: ProblemDetails['transfer'] | undefined
  /** Razón estable de extensión; el `code` y el HTTP no cambian por ella. */
  reason?: ProblemReason | undefined
  /** Solo con `reason: payment_blocked` (PB-1): el pedido que hay que resolver. */
  blockingShortId?: string | undefined
  /** Su UUID, solo si el pedido es de la cuenta que pide. */
  blockingOrderId?: string | undefined
  /** Solo en `POST /business/orders`: el pedido manual anterior que este envío podría repetir (CAX-B-006). */
  previousShortId?: string | undefined
}

/** Respuesta de error canónica (RFC 9457 Problem Details). */
export function problem(code: ApiErrorCode, opts: ProblemOptions = {}): Response {
  const status = ERROR_CODE_STATUS[code]
  const body: ProblemDetails = {
    type: 'about:blank',
    title: opts.title ?? code,
    status,
    code,
    ...(opts.reason === undefined ? {} : { reason: opts.reason }),
    detail: opts.detail,
    requestId: opts.requestId,
    errors: opts.errors,
    ...(opts.transfer === undefined ? {} : { transfer: opts.transfer }),
    ...(opts.blockingShortId === undefined ? {} : { blockingShortId: opts.blockingShortId }),
    ...(opts.blockingOrderId === undefined ? {} : { blockingOrderId: opts.blockingOrderId }),
    ...(opts.previousShortId === undefined ? {} : { previousShortId: opts.previousShortId }),
  }
  return Response.json(body, {
    status,
    headers: { 'content-type': 'application/problem+json', ...opts.headers },
  })
}

/** Respuesta de éxito con envoltura `{ data }` o `{ items, ... }`. */
export function ok<T>(
  data: T,
  opts: { status?: number; headers?: HeadersInit | undefined } = {},
): Response {
  return Response.json({ data }, init(opts))
}

/** Respuesta de éxito directa (sin envoltura) — p.ej. tracking público. */
export function raw<T>(
  data: T,
  opts: { status?: number; headers?: HeadersInit | undefined } = {},
): Response {
  return Response.json(data, init(opts))
}

function isInvalidUuidError(err: unknown): boolean {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message: unknown }).message)
        : ''
  return /invalid input syntax for type uuid/i.test(message)
}

/** Mapea cualquier error a un Problem Details. ZodError y cuerpo no-JSON → 422; id no UUID → 404; DomainError → su code. */
export function handleError(err: unknown, requestId?: string, req?: Request): Response {
  // Las respuestas de error TAMBIÉN necesitan headers CORS: si no, el browser
  // bloquea su lectura cross-origin y el front ve "Failed to fetch" en vez del mensaje.
  const headers = req ? corsHeaders(req) : undefined
  if (err instanceof ZodError) {
    return problem('validation_error', {
      detail: 'La validación de la solicitud falló',
      errors: err.issues.map((i) => ({ field: i.path.join('.') || '(root)', message: i.message })),
      requestId,
      headers,
    })
  }
  if (err instanceof DomainError) {
    return problem(err.code, {
      detail: err.message,
      requestId,
      headers,
      reason: err.reason,
      blockingShortId: err instanceof PaymentBlockedError ? err.blockingShortId : undefined,
      blockingOrderId: err instanceof PaymentBlockedError ? err.blockingOrderId : undefined,
    })
  }
  // `await req.json()` con un cuerpo que no es JSON lanza SyntaxError: es un error del
  // cliente (API-5), no un fallo nuestro; un 500 haría que la app lo reintentara.
  if (err instanceof SyntaxError) {
    // Sin el mensaje (puede traer un trozo del cuerpo): solo el rastro para no ocultar un
    // JSON.parse nuestro que falle con datos del servidor.
    logger.warn('invalid_json_body', requestId === undefined ? {} : { requestId })
    return problem('validation_error', {
      detail: 'El cuerpo de la solicitud no es un JSON válido',
      requestId,
      headers,
    })
  }
  // Un `id` de ruta que no es UUID llega a la base y vuelve como 22P02: el recurso no existe.
  if (isInvalidUuidError(err)) {
    logger.warn('invalid_uuid_param', requestId === undefined ? {} : { requestId })
    return problem('not_found', { detail: 'No encontramos ese recurso.', requestId, headers })
  }
  logger.error('unhandled_error', {
    ...(requestId === undefined ? {} : { requestId }),
    failure: err,
  })
  return problem('internal_error', { detail: 'Ocurrió un error interno', requestId, headers })
}

// Con `exactOptionalPropertyTypes`, `headers: undefined` no es un `ResponseInit` válido.
function init(opts: { status?: number; headers?: HeadersInit | undefined }): ResponseInit {
  return {
    status: opts.status ?? 200,
    ...(opts.headers === undefined ? {} : { headers: opts.headers }),
  }
}
