'use client'

import { Icon } from '@tindivo/ui'
import { useSyncExternalStore } from 'react'
import { useOnline } from '@/hooks/use-online'
import { isUnreachable, subscribeUnreachable } from '@/lib/go-home'
import { queueSize } from '@/lib/offline-queue'

/** Barra superior de conectividad (HU-D-038) + contador de la cola offline. */
export function OfflineBanner() {
  const { online: hasNetwork, justRestored } = useOnline()
  // El teléfono dice que hay red, pero la web no contestó al querer volver al inicio.
  const unreachable = useSyncExternalStore(subscribeUnreachable, isUnreachable, () => false)
  const online = hasNetwork && !unreachable

  if (online && !justRestored) return null

  if (!online) {
    const pending = queueSize()
    return (
      <div className="fixed inset-x-0 top-0 z-[90] bg-danger py-2 pt-[env(safe-area-inset-top)] text-center font-semibold text-[13px] text-white">
        Sin conexión. Reintentando…
        {pending > 0 && (
          <span className="ml-1.5 font-mono text-[11px] opacity-80">
            · {pending} {pending === 1 ? 'acción' : 'acciones'} en cola
          </span>
        )}
      </div>
    )
  }

  return (
    <div className="fixed inset-x-0 top-0 z-[90] bg-success py-2 pt-[env(safe-area-inset-top)] text-center font-semibold text-[13px] text-white">
      <Icon name="check" size={14} /> Conexión restablecida
    </div>
  )
}
