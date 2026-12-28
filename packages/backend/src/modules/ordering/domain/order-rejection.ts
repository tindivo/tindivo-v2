import type { ProblemReason } from '@tindivo/contracts'

/**
 * Razón estable (`reason`) de un rechazo de `create_customer_order` (P0001) a partir de su mensaje.
 *
 * El `code` y el HTTP del rechazo no cambian (siguen siendo `validation_error`): `reason` es un miembro de extensión
 * del Problem Details para que la app no decida por el texto. La comparación es EXACTA: cada patrón está anclado al
 * mensaje completo de la migración `0283_un_recojo_siempre_va_prepagado.sql` (última definición de la función), de
 * modo que un mensaje parecido (el pago mixto «no está disponible») o un nombre de plato escrito por un negocio no
 * puedan cambiar la razón. Un mensaje que no está aquí no lleva razón.
 */
const REASONS: ReadonlyArray<readonly [RegExp, ProblemReason]> = [
  // 0283:136 (el único que ya viaja como código)
  [/^pickup_requires_prepaid$/, 'prepay_required'],
  // 0283:174
  [
    /^Por razones operativas, no podemos procesar tu pedido en este momento\. Escribenos para regularizar\.$/,
    'account_blocked',
  ],
  // 0283:182 y 0283:188
  [/^Pago adelantado requerido para primer pedido\.$/, 'prepay_required'],
  // 0283:461
  [
    /^El total con envio \(S\/ [^)]*\) pasa de S\/ [^,]*, asi que el pago debe ser adelantado\.$/,
    'prepay_required',
  ],
  // 0283:269 y 0283:277 (el nombre del plato lo escribe el negocio: cualquier texto entre las comillas)
  [/^El item "[\s\S]*" no esta disponible$/, 'item_unavailable'],
  [/^El item "[\s\S]*" no se sirve en este turno$/, 'item_unavailable'],
  // 0283:204
  [/^Dirección fuera de la zona de reparto establecida para San Jacinto$/, 'out_of_coverage'],
  // 0283:469
  [
    /^El monto con que pagaras \(S\/ [^)]*\) no cubre el total del pedido \(S\/ [^)]*\)$/,
    'cash_amount_invalid',
  ],
  // 0283:482
  [
    /^El billete máximo aceptado es S\/[0-9.]+\. Usa un billete menor o paga con Yape\/Plin\.$/,
    'cash_amount_invalid',
  ],
  // 0283:487
  [
    /^El vuelto requerido \(S\/[^)]*\) supera el vuelto disponible esta noche \(S\/[^)]*\)\. Paga con un billete menor o usa Yape\/Plin\.$/,
    'cash_amount_invalid',
  ],
]

export function orderRejectionReason(message: string): ProblemReason | undefined {
  for (const [pattern, reason] of REASONS) {
    if (pattern.test(message)) return reason
  }
  return undefined
}

const TOTAL_CHANGED = /^total_changed:(\d+\.\d{2})$/

/**
 * El total de ahora si `create_order_idempotently` no creó el pedido porque ya no es el que el cliente confirmó (0316:
 * P0001 `total_changed` con `detail = 'total_changed:<total>'`); si no, `undefined`.
 */
export function changedTotal(error: {
  message: string
  details?: string | null
}): string | undefined {
  if (error.message !== 'total_changed') return undefined
  return TOTAL_CHANGED.exec(error.details ?? '')?.[1]
}

const PAYMENT_BLOCK = /^payment_block:([A-Za-z0-9]+)$/

/**
 * El `short_id` del pedido que bloquea si el rechazo de `create_customer_order` es el de PB-1 (0304: P0001
 * `payment_block` con `detail = 'payment_block:<short_id>'`); si no, `undefined`. El `short_id` no se valida contra
 * el alfabeto: viene de la base (invariante 1, nunca al rehidratar).
 */
export function paymentBlockShortId(error: {
  message: string
  details?: string | null
}): string | undefined {
  if (error.message !== 'payment_block') return undefined
  return PAYMENT_BLOCK.exec(error.details ?? '')?.[1]
}
