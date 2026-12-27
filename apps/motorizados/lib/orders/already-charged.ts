import type { OrderDetailResponse } from '@/lib/types'
import { doorPayment } from './door-payment'

/**
 * Añade «no vuelvas a cobrar» al motivo de una negativa. El dinero ya puede estar cobrado, y la pantalla vuelve a ofrecer
 * el cobro para registrarlo.
 */
export function withAlreadyCharged(text: string): string {
  return `${/[.!?…]$/.test(text) ? text : `${text}.`} Si ya cobraste, no vuelvas a cobrar.`
}

/**
 * ¿Esta entrega negada se cobra en la puerta? Lo dice el pedido que el servidor acaba de devolver. Si no lo dio (ya no es
 * suyo), cuenta lo que declaró el motorizado: con «Yape» no se sabe, porque también es lo que se manda cuando el negocio
 * ya confirmó el pago.
 */
export function isCollectedAtDoor(
  params: Record<string, unknown>,
  order?: Partial<OrderDetailResponse['order']>,
): boolean {
  if (order?.paymentIntent) {
    return doorPayment({ ...order, paymentIntent: order.paymentIntent }).mode === 'collect'
  }
  return params.paymentReal === 'paid_cash' || params.paymentReal === 'paid_mixed'
}
