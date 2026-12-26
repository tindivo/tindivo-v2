import type { CashChoice } from '@/lib/cart'
import { soles } from '@/lib/format'

/**
 * La regla del vuelto, en un solo sitio.
 *
 * POR QUÉ EXISTE ESTE FICHERO
 *   La regla estaba escrita DOS veces con las mismas tres ramas y los mismos
 *   textos: en `cash-selector` (lo que ve el cliente mientras elige) y en
 *   `use-checkout-actions` (lo que se comprueba al enviar, contra un
 *   `max_change` recién pedido al servidor). El CTA parlante necesitaba una
 *   tercera, y tres copias de una regla de dinero es exactamente el fallo que
 *   ya costó caro con la contraentrega: cuando la 0171 amplió qué cuenta como
 *   historial, la copia del API se quedó con el criterio viejo y rechazaba con
 *   403 pedidos que la RPC sí aceptaba.
 *
 * QUÉ NO ES
 *   No es la autoridad. La autoridad es `create_customer_order`, que vuelve a
 *   mirar el techo con la caja de esa noche delante. Esto es lo que el cliente
 *   lee, y su trabajo es no contradecir al servidor: por eso `placeOrder` la
 *   llama con el `max_change` FRESCO de `effective_max_change`, no con el que
 *   el navegador tenga cacheado desde que montó la pantalla.
 */
export interface CashLimits {
  /** Total del pedido, envío incluido. */
  total: number
  /** Billete más grande admitido (`app_settings.max_cash_bill`). */
  maxCashBill: number
  /** Vuelto que la caja del negocio tiene ESTA NOCHE. Cero es válido. */
  maxChange: number
}

/**
 * El billete más grande con el que se puede pagar hoy: el menor entre el tope
 * global y lo que el vuelto de la noche alcanza a cubrir.
 */
export function maxDeclarable({ total, maxCashBill, maxChange }: CashLimits): number {
  return Math.min(maxCashBill, total + maxChange)
}

/** El monto escrito a mano se declara en múltiplos de S/0.50. */
export const CASH_STEP = 0.5

/**
 * Sube al múltiplo de S/0.50. Hacia ARRIBA: al más cercano, S/48.20 bajaba a S/48.00 y ya no cubría el total. El monto
 * justo no se toca, es el mismo «Exacto» escrito a mano. Si al subir se pasa del máximo que la pantalla anuncia, baja al
 * múltiplo anterior, y si ese ya no cubre el total se queda en lo escrito: lo que se le dice que puede pagar tiene que valer.
 */
export function roundCustomCash(amount: number, limits: CashLimits): number {
  const cents = Math.round(amount * 100)
  const total = Math.round(limits.total * 100)
  if (cents === total) return limits.total
  const step = CASH_STEP * 100
  const max = Math.round(maxDeclarable(limits) * 100)
  const up = Math.ceil(cents / step) * step
  if (cents > max || up <= max || cents < total) return up / 100
  const down = Math.floor(cents / step) * step
  return (down >= total ? down : cents) / 100
}

/**
 * Con cuánto paga, en soles. Es lo que se valida, lo que se pinta y lo que se envía: el envío lo redondeaba por su
 * cuenta y un «Exacto» de S/48.20 llegaba al servidor como S/48.00, que lo rechazaba.
 */
export function payingAmount(choice: CashChoice, custom: string, limits: CashLimits): number {
  if (choice === 'exact') return limits.total
  if (choice !== 'custom') return Number(choice)
  return roundCustomCash(Number.parseFloat(custom) || 0, limits)
}

/** El vuelto que saldría de pagar con `paying`. Nunca negativo. */
export function changeFor(paying: number, total: number): number {
  return Math.max(0, Math.round((paying - total) * 100) / 100)
}

/**
 * Por qué este monto no vale, o `null` si vale.
 *
 * El orden de las ramas ES la precedencia y no es cosmético: un monto que no
 * cubre el total tampoco genera un vuelto que comparar, así que esa rama va
 * primero. Se conserva tal cual estaba en `cash-selector`.
 */
export function cashError(paying: number, limits: CashLimits): string | null {
  const { total, maxCashBill, maxChange } = limits

  if (!Number.isFinite(paying) || paying <= 0) {
    return `Escribe con cuánto vas a pagar (hasta ${soles(maxDeclarable(limits))}).`
  }
  if (paying < total) {
    return `El monto debe cubrir el total (${soles(total)}).`
  }
  if (paying > maxCashBill) {
    return `El monto máximo con el que puedes pagar es ${soles(maxCashBill)}.`
  }

  const change = changeFor(paying, total)
  if (change > maxChange) {
    if (maxChange <= 0) {
      return `Esta noche el negocio no tiene vuelto: paga con ${soles(total)} exactos o elige Yape o Plin.`
    }
    // Se redondea HACIA ABAJO a propósito: un céntimo de más por encima del
    // techo lo rechazaría el servidor, y el consejo dejaría de ser un consejo.
    const tope = Math.floor((total + maxChange) * 100) / 100
    return `Con ${soles(paying)} el vuelto sería ${soles(change)}, y esta noche hay hasta ${soles(maxChange)}. Paga con ${soles(tope)} o menos, o elige Yape o Plin.`
  }
  return null
}
