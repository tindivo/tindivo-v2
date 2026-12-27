import { isActionInFlight } from '../direct-actions'
import { getOptimistic, paintedStatus } from '../offline-queue'

/**
 * Lo que el motorizado ve al tocar «Soltar» (D-R2-3). Viaja con el «soltar», también si se queda en la cola, y el servidor
 * lo rechaza si después llegó al local, o lo soltó y lo volvió a tomar (`heading_at` es de cada vez que se toma): un
 * «soltar» que se creía fallido no le quita un pedido con el que siguió.
 *
 * Cuenta lo que ya tocó aunque el servidor aún no lo sepa: con su «Llegué» pendiente o viajando, está en el local.
 */
export function seenOnRelease(order: { id: string; status: string; headingAt: string | null }): {
  expectedStatus: 'heading_to_restaurant' | 'waiting_at_restaurant'
  expectedHeadingAt?: string
} {
  const onTheWay =
    paintedStatus(order.status, getOptimistic()[order.id]) === 'heading_to_restaurant' &&
    !isActionInFlight(order.id, 'arrived')
  return {
    expectedStatus: onTheWay ? 'heading_to_restaurant' : 'waiting_at_restaurant',
    ...(order.headingAt ? { expectedHeadingAt: order.headingAt } : {}),
  }
}
