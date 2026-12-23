import type { QueuedTransition } from './offline-queue'
import type { OrderDetailResponse } from './types'

/** El estado en que queda el pedido con cada acción, para pintarlo antes de que el servidor la registre. */
export const NEXT_STATUS: Record<string, string> = {
  arrived: 'waiting_at_restaurant',
  pickup: 'picked_up',
  deliver: 'delivered',
  no_show: 'cancelled',
}

/** El orden del viaje, para saber si un pedido ya pasó por el estado que pedía la acción. */
const STATUS_RANK = {
  heading_to_restaurant: 1,
  waiting_at_restaurant: 2,
  picked_up: 3,
  delivered: 4,
} as const satisfies Record<string, number>

export function statusRank(status: string): number {
  return (STATUS_RANK as Record<string, number>)[status] ?? 0
}

/**
 * Qué hacer con una acción guardada según el pedido que devuelve el servidor:
 *
 * - `adopt`: el pedido es de esta cuenta y la acción aún no está hecha. Si el estado ya no la admite (p. ej. lo
 *   cancelaron), el servidor la negará por el camino normal y, si es una entrega, su dueño verá el aviso.
 * - `done`: ya está hecha Y COMO SE PIDIÓ. Solo esto se retira sin avisar.
 * - `different`: el pedido ya está en ese estado, pero lo registrado no es lo que se hizo (otro método, otro reparto
 *   mixto, otro motivo de cancelación), o es un «soltar» y sigue a su cargo camino del local. Se retira, porque
 *   reenviarla daría 409 (o soltaría tarde), y se le dice al motorizado (`detail`).
 * - `keep`: no es suyo (vista previa de un pedido tomable), o es una acción que no se sabe reconciliar.
 */
export type Reconciliation =
  | { verdict: 'adopt' | 'done' | 'keep' }
  | { verdict: 'different'; detail: string }

type Order = Pick<
  OrderDetailResponse['order'],
  'status' | 'arrivedAtCustomerAt' | 'paymentReal' | 'cashAmount' | 'yapeAmount' | 'cancelReason'
>

/**
 * LA ÚNICA COMPARACIÓN entre una acción guardada y el servidor. La usan lo heredado sin dueño y lo que el servidor negó
 * al reenviar: con dos comparaciones, una retiraba como hecha una entrega cobrada en efectivo y registrada como Yape.
 */
export function reconcileWithOrder(
  item: Pick<QueuedTransition, 'action' | 'params'>,
  detail: { isPreview: boolean; order: Order },
): Reconciliation {
  if (detail.isPreview) return { verdict: 'keep' }
  const { order } = detail
  const doneIf = (done: boolean): Reconciliation => ({ verdict: done ? 'done' : 'adopt' })
  switch (item.action) {
    // Tomar no se encola: si ya es suyo, está hecho; nunca se reenvía.
    case 'take':
      return { verdict: 'done' }
    case 'arrived':
      return doneIf(statusRank(order.status) >= STATUS_RANK.waiting_at_restaurant)
    case 'pickup':
      return doneIf(statusRank(order.status) >= STATUS_RANK.picked_up)
    case 'arrived_customer':
      return doneIf(order.arrivedAtCustomerAt != null || order.status === 'delivered')
    case 'deliver':
      if (order.status !== 'delivered') return { verdict: 'adopt' }
      if (samePayment(item.params, order)) return { verdict: 'done' }
      return {
        verdict: 'different',
        detail: 'ya figura entregado con otra forma de pago. Avísale al restaurante.',
      }
    case 'no_show':
      if (order.status !== 'cancelled') return { verdict: 'adopt' }
      if (order.cancelReason === 'no_show') return { verdict: 'done' }
      return {
        verdict: 'different',
        detail: 'ya figura cancelado por otro motivo. Avísale al restaurante.',
      }
    // Un «soltar» que llega hasta aquí no se reenvía: lo negaron o caducó. Si el pedido ya se recogió, se cerró o no es
    // suyo, no hay nada que decir.
    case 'release':
      return order.status === 'heading_to_restaurant' || order.status === 'waiting_at_restaurant'
        ? { verdict: 'different', detail: 'sigue a tu cargo.' }
        : { verdict: 'done' }
    default:
      return { verdict: 'keep' }
  }
}

/** ¿Lo registrado es lo que se cobró? Solo se compara lo que la acción declaró. */
function samePayment(params: Record<string, unknown>, order: Order): boolean {
  const { paymentReal } = params
  // «Tal cual lo planeado» no declara importes: los del plan que vio el motorizado van aparte (`planned`). Lo encolado
  // antes de guardarlos no los trae, y entonces no se puede comparar el reparto.
  const { cashAmount, yapeAmount } = { ...(params.planned as object | undefined), ...params } as {
    cashAmount?: unknown
    yapeAmount?: unknown
  }
  // Un prepago se registra como `paid_prepaid` mande lo que mande la app.
  if (paymentReal == null || order.paymentReal === 'paid_prepaid') return true
  if (order.paymentReal !== paymentReal) return false
  return (
    paymentReal !== 'paid_mixed' ||
    ((cashAmount == null || sameCents(cashAmount, order.cashAmount)) &&
      (yapeAmount == null || sameCents(yapeAmount, order.yapeAmount)))
  )
}

function sameCents(a: unknown, b: unknown): boolean {
  return Math.round(Number(a) * 100) === Math.round(Number(b) * 100)
}
