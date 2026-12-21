'use client'

import { Icon } from '@tindivo/ui'
import { useEffect, useState } from 'react'
import {
  type DiscardedDeliveryNotice,
  dismissDiscardedDelivery,
  listDiscardedDeliveries,
  subscribeDiscardedDeliveries,
} from '@/lib/discarded-deliveries'

/**
 * Aviso de las entregas sin señal que el servidor no registró (ver `lib/discarded-deliveries.ts`).
 *
 * No se va solo, a diferencia del toast: el pedido sigue abierto en el servidor y el motorizado tiene que hacer algo
 * (volver al pedido y registrar la entrega como corresponde). Se cierra con la X, uno por uno. Va montado en el
 * layout raíz para verse en cualquier pantalla, también en la ficha del pedido. Solo enseña los de la cuenta con
 * sesión, y se repinta al cambiar de sesión (D-005).
 */
export function DiscardedDeliveriesNotice() {
  const [items, setItems] = useState<DiscardedDeliveryNotice[]>([])

  useEffect(() => {
    const refresh = () => setItems(listDiscardedDeliveries())
    refresh()
    return subscribeDiscardedDeliveries(refresh)
  }, [])

  if (items.length === 0) return null

  return (
    <div className="fixed inset-x-3 top-[calc(76px+env(safe-area-inset-top))] z-[95] mx-auto flex max-w-[456px] flex-col gap-2">
      {items.map((d) => {
        const which = d.shortId ? `de #${d.shortId} ` : ''
        return (
          <div
            key={d.key}
            role="alert"
            className="flex items-start gap-2.5 rounded-2xl border border-danger/30 bg-danger-soft px-3.5 py-3 text-danger shadow-[0_8px_24px_-8px_rgba(0,0,0,0.25)]"
          >
            <Icon name="error" size={20} filled className="mt-px shrink-0" />
            <p className="min-w-0 flex-1 text-[13px] font-semibold leading-snug">
              Tu entrega {which}no se registró: {d.detail}
              {/* No se pudo guardar en el teléfono (D-004): que lo sepa antes de cerrar la app. */}
              {!d.persisted && (
                <span className="mt-1 block font-medium">
                  Anótalo: este aviso se borra si cierras la app.
                </span>
              )}
            </p>
            <button
              type="button"
              onClick={() => dismissDiscardedDelivery(d.key)}
              aria-label={`Cerrar aviso de la entrega${d.shortId ? ` #${d.shortId}` : ''}`}
              className="-m-1.5 shrink-0 rounded-full p-1.5 active:bg-danger/10"
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
