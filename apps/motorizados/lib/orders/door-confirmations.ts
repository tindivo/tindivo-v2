'use client'

import { useEffect, useRef, useSyncExternalStore } from 'react'
import { readEpochOf, sessionEpoch, subscribeSessionScope } from '@/lib/session-scope'
import type { OrderDetailResponse } from '@/lib/types'
import { type DoorPayment, doorPayment } from './door-payment'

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
/** Sube con cada cambio: para quien pinta una lista entera (`useDoorConfirmationsRevision`). */
let revision = 0

function emit() {
  revision++
  for (const l of listeners) l()
}

// Al cambiar de sesión se repinta quien lo lea: lo confirmado de la anterior ya no vale.
subscribeSessionScope(() => {
  sync()
  emit()
})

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
  markDoorConfirmedMany([orderId], atEpoch)
}

/**
 * Varios a la vez, con un solo repintado: lo que trae una lectura del board (D-002, R2). La bandeja también ve
 * `payment_verified_at`, y lo que vio no puede perderse con una respuesta vieja posterior ni dejar de llegar a la
 * hoja de cobro. Quien llama decide qué filas cuentan (la misma regla que `doorPayment`: pago único, nunca manual).
 */
export function markDoorConfirmedMany(orderIds: Iterable<string>, atEpoch: number): void {
  sync()
  if (atEpoch !== epochSeen) return
  let changed = false
  for (const id of orderIds) {
    if (confirmed.has(id)) continue
    confirmed.add(id)
    changed = true
  }
  if (changed) emit()
}

export function subscribeDoorConfirmations(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** ¿Esta sesión ya vio confirmado el pago único de este pedido? Se repinta al cambiar. */
export function useDoorConfirmed(orderId: string): boolean {
  return useSyncExternalStore(
    subscribeDoorConfirmations,
    () => isDoorConfirmed(orderId),
    () => false,
  )
}

/** Repinta cuando cambia cualquier confirmación conocida (listas que leen `isDoorConfirmed`). */
export function useDoorConfirmationsRevision(): number {
  return useSyncExternalStore(
    subscribeDoorConfirmations,
    () => revision,
    () => 0,
  )
}

type DoorOrder = Pick<
  OrderDetailResponse['order'],
  'id' | 'paymentIntent' | 'paymentVerifiedAt' | 'hasPaymentProof' | 'paymentProofStatus'
> & { isManual?: boolean }

/**
 * Lo que hay que hacer con el dinero en la puerta, sin releer: el detalle MÁS lo
 * que esta sesión ya vio confirmado (por la tarjeta de cobro, la hoja…). Lo usan
 * las superficies que solo informan —el hero, la hoja de recogida—, para que
 * ninguna mande cobrar lo que otra ya vio confirmado. Las que releen usan
 * `useDoorPayment`.
 */
export function useKnownDoorPayment(order: DoorOrder): DoorPayment {
  const known = useDoorConfirmed(order.id)
  const fromProps = doorPayment(order)
  const propsConfirmed = fromProps.mode === 'confirmed_by_business'
  // La época de la lectura que trajo el detalle o, si no viene apuntada, la de la vista al montarse; nunca la vigente
  // (revisión ajena del lote D, punto 3).
  const viewEpoch = useRef(sessionEpoch())
  const atEpoch = readEpochOf(order) ?? viewEpoch.current
  useEffect(() => {
    if (propsConfirmed) markDoorConfirmed(order.id, atEpoch)
  }, [propsConfirmed, order.id, atEpoch])
  if (fromProps.mode === 'collect' && known && !order.isManual) {
    return { mode: 'confirmed_by_business', proof: fromProps.proof }
  }
  return fromProps
}

export function resetDoorConfirmationsForTests(): void {
  confirmed.clear()
  epochSeen = sessionEpoch()
}
