'use client'

import { useMemo, useSyncExternalStore } from 'react'
import { isClosing, subscribeQueue } from '@/lib/offline-queue'

/** ¿Hay una entrega o un «no apareció» de este pedido sin confirmar? (`isClosing`), al día con la cola. */
export function useIsClosing(orderId: string): boolean {
  return useSyncExternalStore(
    subscribeQueue,
    () => isClosing(orderId),
    () => false,
  )
}

/** Lo mismo para una lista: los que están sin confirmar. */
export function useClosingOrders(orderIds: string[]): ReadonlySet<string> {
  const closing = useSyncExternalStore(
    subscribeQueue,
    () => orderIds.filter(isClosing).join(),
    () => '',
  )
  return useMemo(() => new Set(closing.split(',')), [closing])
}
