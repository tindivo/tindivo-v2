import type { PaymentIntent } from '@tindivo/contracts'
import type { PaymentChoice } from '@/lib/cart'

/**
 * Con qué se paga este pedido: lo que se marca en pantalla y lo que se envía.
 *
 * Cuando el pedido obliga a prepagar (monto, cuenta o recojo) se impone el prepago sin borrar lo que eligió el cliente,
 * y al levantarse la obligación vuelve.
 */
export function effectivePayment(choice: PaymentChoice | null, mustPrepay: boolean): PaymentIntent {
  if (mustPrepay) return 'prepaid'
  return choice?.intent ?? 'pending_cash'
}
