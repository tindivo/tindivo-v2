import type { ApiErrorCode } from '@tindivo/contracts'

/**
 * Razón estable de un rechazo de `create_customer_order` (P0001) a partir de su mensaje.
 *
 * La función de la base lanza los textos en español (y uno ya es un código: `pickup_requires_prepaid`),
 * y la app decide por `code`, nunca por el texto. Los mensajes no reconocidos siguen como `validation_error`,
 * que es lo que devolvían antes: así una razón nueva en SQL nunca cambia un código ya publicado.
 */
const REASONS: ReadonlyArray<readonly [RegExp, ApiErrorCode]> = [
  [/^pickup_requires_prepaid$/, 'prepay_required'],
  [/Por razones operativas, no podemos procesar tu pedido/i, 'account_blocked'],
  [/Pago adelantado requerido/i, 'prepay_required'],
  [/el pago debe ser adelantado/i, 'prepay_required'],
  [/no est[aá] disponible|no se sirve en este turno/i, 'item_unavailable'],
  [/fuera de la zona de reparto/i, 'out_of_coverage'],
  [/no cubre el total del pedido/i, 'cash_amount_invalid'],
  [/El billete m[aá]ximo aceptado/i, 'cash_amount_invalid'],
  [/El vuelto requerido/i, 'cash_amount_invalid'],
]

export function orderRejectionCode(message: string): ApiErrorCode {
  for (const [pattern, code] of REASONS) {
    if (pattern.test(message)) return code
  }
  return 'validation_error'
}
