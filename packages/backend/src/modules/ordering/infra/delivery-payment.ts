import { DomainError } from '@tindivo/core'
import type { TypedSupabaseClient } from '@tindivo/supabase'

/**
 * El pago único del cliente de confianza (0302) habla con SQL por cuatro RPC; aquí solo se
 * traducen sus errores. La regla (dueño, estado, intentos, ruta, archivo) vive en SQL y no se
 * copia: `hint` es el contrato interno entre la función y la API (DB-16).
 */

const CONFLICT_HINTS = new Set([
  'order_not_pending_yape',
  'order_closed',
  'order_not_accepted',
  'payment_already_confirmed',
  // DA-30 (0306): la captura anterior sigue en revisión; el segundo intento espera al rechazo.
  'proof_in_review',
  'no_proof_to_reject',
  'proof_attempt_mismatch',
])
const VALIDATION_HINTS = new Set([
  'invalid_proof_path',
  'proof_file_missing',
  'invalid_reason_code',
])

interface RpcError {
  code?: string
  hint?: string | null
  message: string
}

/**
 * La confirmación está apagada (CAX-004: los rollbacks de la 0303 y la 0306 le quitan el EXECUTE a `service_role`).
 * Lo dice la función a quien ya había pasado el permiso, y Postgres (42501) a las llamadas siguientes. Se compara el
 * mensaje entero: cualquier otro 42501 es un fallo nuestro y sigue siendo 500.
 */
function isConfirmationDisabled(error: RpcError): boolean {
  return (
    (error.code === 'P0001' && error.hint === 'payment_confirmation_disabled') ||
    (error.code === '42501' &&
      error.message === 'permission denied for function confirm_delivery_payment')
  )
}

/**
 * La base está revertida (CAX-A2-005): los rollbacks quitan las cuatro funciones de la 0302 y esta API se queda puesta,
 * porque el APK publicado necesita sus campos. PGRST202 lo dice PostgREST; 42883, Postgres, mientras PostgREST no recarga
 * su esquema. Se mira el nombre: que falte otra función es un fallo nuestro y sigue siendo 500.
 */
const MISSING_FUNCTION = new Set(['PGRST202', '42883'])
function isMissing(error: RpcError, ...names: string[]): boolean {
  return (
    MISSING_FUNCTION.has(error.code ?? '') &&
    names.some((name) => new RegExp(`\\bpublic\\.${name}\\b`).test(error.message))
  )
}

/** Lo que dijo la RPC cuando se negó; `null` si el fallo no es de negocio. */
export function deliveryPaymentDomainError(error: RpcError): DomainError | null {
  if (error.code === 'P0002') return new DomainError('Pedido no encontrado', 'not_found')
  if (isConfirmationDisabled(error) || isMissing(error, 'confirm_delivery_payment'))
    return new DomainError(
      'Por ahora no se puede confirmar el pago desde aquí y no quedó confirmado. Si ya te llegó, llama al motorizado para que no lo cobre otra vez y avisa a Tindivo.',
      'conflict',
    )
  if (isMissing(error, 'reject_delivery_payment_proof'))
    return new DomainError(
      'Por ahora no se puede revisar la captura desde aquí. Avisa a Tindivo.',
      'conflict',
    )
  if (error.code !== 'P0001') return null
  const hint = error.hint ?? ''
  // Intentos agotados: lo mismo que responde el prepago (403).
  if (hint === 'proof_attempts_exhausted') return new DomainError(error.message, 'forbidden')
  if (CONFLICT_HINTS.has(hint)) return new DomainError(error.message, 'invalid_state_transition')
  if (VALIDATION_HINTS.has(hint)) return new DomainError(error.message, 'validation_error')
  return null
}

const NIL_UUID = '00000000-0000-0000-0000-000000000000'

/**
 * ¿Puede el negocio confirmar ahora un pago único? Se le pregunta a la misma función con un pedido que no existe: si
 * contesta «no encontrado» (P0002), está y esta API la puede ejecutar; apagada da 42501 y revertida, PGRST202 o 42883.
 * No escribe nada. Con cualquier otra respuesta (un corte, un plazo agotado) no se sabe, y sale `null`. Ni con `false` ni
 * con `null` se invita a pagar: un pago que nadie puede confirmar se cobraría otra vez en la puerta.
 */
export async function canConfirmDeliveryPayment(db: TypedSupabaseClient): Promise<boolean | null> {
  const { error } = await db.rpc('confirm_delivery_payment', {
    p_order_id: NIL_UUID,
    p_actor_user_id: NIL_UUID,
  })
  if (error?.code === 'P0002') return true
  if (error && (isConfirmationDisabled(error) || isMissing(error, 'confirm_delivery_payment')))
    return false
  return null
}

function unexpected(what: string, error: unknown): Error {
  // Sin el texto del proveedor: viaja como `cause` y el logger solo lo describe.
  return new Error(what, { cause: error })
}

/**
 * El intento que gastaría la próxima captura del pago único, o `null` si el pedido no es de
 * ese tipo o la base no lo conoce (la API entonces deja hablar al prepago: 409). El resto de negativas sí se lanzan.
 */
export async function deliveryProofNextAttempt(
  db: TypedSupabaseClient,
  orderId: string,
  customerUserId: string,
): Promise<number | null> {
  const { data, error } = await db.rpc('delivery_payment_proof_next_attempt', {
    p_order_id: orderId,
    p_customer_user_id: customerUserId,
  })
  if (error) {
    if (error.code === 'P0001' && error.hint === 'order_not_pending_yape') return null
    if (isMissing(error, 'delivery_payment_proof_next_attempt')) return null
    throw (
      deliveryPaymentDomainError(error) ??
      unexpected('No se pudo consultar el intento de la captura', error)
    )
  }
  if (typeof data !== 'number') {
    throw new Error('delivery_payment_proof_next_attempt no devolvió un intento')
  }
  return data
}

export interface RegisteredDeliveryProof {
  /** Verdadero si la misma ruta ya estaba registrada (respuesta perdida): no hay aviso que mandar. */
  replayed: boolean
}

/**
 * El cliente registra la captura del pago único. Devuelve `null` si el pedido no es de ese tipo o la base no
 * lo conoce (la API entonces deja el error del prepago). NO cambia el estado del pedido.
 */
export async function registerDeliveryPaymentProof(
  db: TypedSupabaseClient,
  orderId: string,
  customerUserId: string,
  path: string,
): Promise<RegisteredDeliveryProof | null> {
  const { data, error } = await db.rpc('register_delivery_payment_proof', {
    p_order_id: orderId,
    p_customer_user_id: customerUserId,
    p_path: path,
  })
  if (error) {
    if (error.code === 'P0001' && error.hint === 'order_not_pending_yape') return null
    if (isMissing(error, 'register_delivery_payment_proof')) return null
    throw (
      deliveryPaymentDomainError(error) ??
      unexpected('No se pudo registrar la captura del pago', error)
    )
  }
  return { replayed: Boolean((data as { replayed?: boolean } | null)?.replayed) }
}

/** `timestamptz` de Postgres (con offset y fracciones) a UTC con `Z` (TS-11). */
export function toUtcIso(value: unknown): string {
  const date = new Date(String(value))
  if (Number.isNaN(date.getTime())) throw new Error('La base devolvió una fecha que no se lee')
  return date.toISOString()
}

/** Estados en los que el negocio ya aceptó el pedido con entrega (donde el pago único admite captura). */
const ACCEPTED = [
  'confirmed',
  'preparing',
  'waiting_driver',
  'heading_to_restaurant',
  'waiting_at_restaurant',
  'picked_up',
]

/** Lo que `numeric(10,2)::text` puede dar: signo `-` opcional, hasta 8 enteros y hasta 2 decimales. */
const NUMERIC_10_2_TEXT = /^(-?)(\d{1,8})(?:\.(\d{1,2}))?$/

/**
 * Céntimos exactos de un importe `numeric(10,2)`, leídos dígito a dígito de su texto (`columna::text`): sin
 * `Number(texto)` ni `* 100`. Solo texto: un número es lo que entrega PostgREST sin `::text`, ya pasado por
 * `JSON.parse`, y se rechaza para que nadie vuelva a sumar en flotante. Lo que `numeric(10,2)::text` no da (más de
 * dos decimales, exponente, hexadecimal, espacios, `+`) también. Un negativo vale: la columna no tiene CHECK.
 */
function toCents(value: unknown): number {
  const match = typeof value === 'string' ? NUMERIC_10_2_TEXT.exec(value) : null
  if (!match) throw new Error('Importe del pedido ilegible')
  const [, sign = '', units = '', fraction = ''] = match
  // Enteros seguros: como mucho 9 999 999 999 céntimos en valor absoluto.
  const cents = Number.parseInt(units, 10) * 100 + Number.parseInt(fraction.padEnd(2, '0'), 10)
  return sign === '-' ? -cents : cents
}

/**
 * Total del prepago como "E.CC": se suma en céntimos enteros, nunca en coma flotante. Un componente puede ser
 * negativo; un total negativo no es un cobro y lanza.
 */
export function prepayTotalText(orderAmount: unknown, deliveryFee: unknown): string {
  const cents = toCents(orderAmount) + toCents(deliveryFee)
  if (cents < 0) throw new Error('Importe del pedido ilegible')
  const digits = String(cents).padStart(3, '0')
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`
}

/** El pago único del cliente de confianza: paga con Yape o Plin al negocio, con captura opcional, un pedido con entrega. */
export function isSinglePayment(order: {
  payment_intent: string
  delivery_method: string
}): boolean {
  return order.payment_intent === 'pending_yape' && order.delivery_method === 'delivery'
}

/**
 * Qué puede hacer el cliente con la captura. La regla del servidor, no la de la app: en el prepago
 * la captura es obligatoria y solo se sube esperando el pago; en el pago único del cliente de
 * confianza es opcional y se admite con el pedido aceptado, mientras el negocio no confirme el
 * ingreso. En los dos casos, dos intentos; en el pago único, el segundo solo después de que el
 * negocio rechace el primero (DA-30, 0306).
 *
 * `confirmable` ([canConfirmDeliveryPayment]) solo cuenta en el pago único: si el negocio no lo puede confirmar, no hay
 * pago por adelantado que ofrecer y el pedido se cobra en la puerta como siempre. `proofOptional` sale entonces `false`,
 * que es lo que hace a Android quitar la tarjeta entera; sigue en `true` si ya hay una captura en revisión, para que
 * quien ya la envió no la pierda de vista. Con `null` (no se sabe) sigue en `true` pero no se puede subir: Android se
 * queda con la tarjeta sin número y vuelve a preguntar solo, en vez de retirarla por un corte de un momento.
 */
export function prepayProofState(
  order: {
    status: string
    payment_intent: string
    delivery_method: string
    proof_attempt: number | null
    payment_proof_status: string | null
    payment_verified_at: string | null
  },
  confirmable: boolean | null,
) {
  const attemptsLeft = (order.proof_attempt ?? 0) < 2
  const single = isSinglePayment(order)
  // DA-30 (0306): el segundo intento del pago único solo tras el rechazo del primero.
  const previousInReview =
    (order.proof_attempt ?? 0) >= 1 && order.payment_proof_status !== 'rejected'
  const canUploadProof = single
    ? confirmable === true &&
      ACCEPTED.includes(order.status) &&
      order.payment_verified_at === null &&
      attemptsLeft &&
      !previousInReview
    : order.payment_intent === 'prepaid' && order.status === 'awaiting_payment' && attemptsLeft
  return {
    proofOptional:
      single &&
      (confirmable !== false ||
        order.payment_verified_at !== null ||
        order.payment_proof_status === 'pending'),
    canUploadProof,
    paymentProofStatus: order.payment_proof_status ?? null,
    paymentVerifiedAt: order.payment_verified_at
      ? new Date(order.payment_verified_at).toISOString()
      : null,
  }
}
