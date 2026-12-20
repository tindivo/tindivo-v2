'use client'

import { sessionEpoch } from '@/lib/session-scope'

/**
 * Los pedidos cuyo pago único ya se vio confirmado por el negocio en ESTA sesión (D-002, R1 de la versión final).
 *
 * La tarjeta de cobro y la hoja de entrega tienen cada una su `useDoorPayment`. Sin una fuente común, lo que una
 * relectura de la tarjeta supo («el negocio confirmó, no cobres») no lo sabía la hoja: nacía con las props viejas
 * en «cobra» y, si su propia lectura fallaba, recomendaba cobrar con el QR. Aquí queda lo ya visto, por pedido.
 *
 * Es MONOTÓNICO: una vez confirmado no se desmarca. El servidor no deshace una confirmación
 * (`confirm_delivery_payment` es idempotente), así que un «cobra» posterior solo puede ser un dato viejo.
 *
 * Es DE LA SESIÓN: al cambiar de dueño (`session-scope.ts`) se vacía, y una confirmación que se leyó con un `epoch`
 * anterior no se apunta.
 */

const confirmed = new Set<string>()
const listeners = new Set<() => void>()
let epochSeen = sessionEpoch()

function sync() {
  const now = sessionEpoch()
  if (now !== epochSeen) {
    confirmed.clear()
    epochSeen = now
  }
}

export function isDoorConfirmed(orderId: string): boolean {
  sync()
  return confirmed.has(orderId)
}

/** `atEpoch`: el de la sesión en que salió la lectura que lo confirmó. */
export function markDoorConfirmed(orderId: string, atEpoch: number): void {
  sync()
  if (atEpoch !== epochSeen || confirmed.has(orderId)) return
  confirmed.add(orderId)
  for (const l of listeners) l()
}

export function subscribeDoorConfirmations(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetDoorConfirmationsForTests(): void {
  confirmed.clear()
  epochSeen = sessionEpoch()
}
