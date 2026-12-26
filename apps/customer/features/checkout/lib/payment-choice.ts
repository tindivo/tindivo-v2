import type { PaymentIntent } from '@tindivo/contracts'
import type { PaymentChoice } from '@/lib/cart'

/**
 * Con qué se paga este pedido: lo que se marca en pantalla y lo que se envía.
 *
 * La elección del cliente manda y no se pisa. Cuando el pedido obliga a prepagar (monto, cuenta o recojo) se impone el
 * prepago sin borrarla, y al levantarse la obligación vuelve lo que él eligió. A quien no eligió nada y ya vio «antes
 * de recibir» marcado se le deja ahí: pasarlo solo a efectivo sería cambiarle el pago sin avisar.
 */
export function effectivePayment({
  choice,
  mustPrepay,
  wasForced,
}: {
  choice: PaymentChoice | null
  mustPrepay: boolean
  /** ¿Esta pantalla ya obligó a prepagar alguna vez? */
  wasForced: boolean
}): PaymentIntent {
  if (mustPrepay) return 'prepaid'
  return choice?.intent ?? (wasForced ? 'prepaid' : 'pending_cash')
}
