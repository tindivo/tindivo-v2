'use client'

import { Icon, IconButton } from '@tindivo/ui'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useCourierNotices } from '@/hooks/use-courier-attempts'
import { type CourierAttempt, dismissCourierNotice } from '@/lib/courier-attempts'
import {
  type DiscardedDeliveryNotice,
  dismissDiscardedDelivery,
  listDiscardedDeliveries,
  subscribeDiscardedDeliveries,
} from '@/lib/discarded-deliveries'
import { legacyNeedsNotice, subscribeQueue } from '@/lib/offline-queue'
import { withAlreadyCharged } from '@/lib/orders/already-charged'
import { sessionOwner, subscribeSessionScope } from '@/lib/session-scope'

function subscribeLegacy(listener: () => void): () => void {
  const offQueue = subscribeQueue(listener)
  const offSession = subscribeSessionScope(listener)
  return () => {
    offQueue()
    offSession()
  }
}

/**
 * ¿Hay que avisar de algo de la versión anterior de la app (D-006)? Solo con sesión, mientras falte preguntarle al
 * servidor por alguno con esta cuenta o haya uno suyo adoptado que aún no salió (`legacyNeedsNotice`). El aviso no dice
 * de qué pedido ni de quién es, porque hasta que el servidor lo confirme puede ser de otra cuenta.
 */
function useLegacyPending(): boolean {
  return useSyncExternalStore(
    subscribeLegacy,
    () => {
      const owner = sessionOwner()
      return owner != null && legacyNeedsNotice(owner)
    },
    () => false,
  )
}

function noticeText(d: DiscardedDeliveryNotice): string {
  const number = d.shortId ? ` #${d.shortId}` : ''
  if (d.action === 'release') {
    if (d.unsaved)
      return `No sabemos si se soltó el pedido${number}. Míralo antes de soltarlo otra vez.`
    return d.pending
      ? `Soltar el pedido${number} quedó pendiente de enviar. Hasta que se confirme, cuenta con que sigue a tu cargo.`
      : `No se soltó el pedido${number}: sigue a tu cargo. Suéltalo otra vez si aún quieres.`
  }
  const noShow = d.action === 'no_show'
  const of = number && ` de${number}`
  const what = `${noShow ? 'reporte de «no apareció»' : 'entrega'}${of}`
  const dontCharge = noShow ? '' : ' No vuelvas a cobrar.'
  if (d.unsaved) {
    return `No sabemos si tu ${what} se registró y el teléfono no pudo guardar el intento. Mira el pedido antes de registrarlo otra vez.${dontCharge}`
  }
  if (d.pending) {
    return `Tu ${noShow ? 'reporte' : 'entrega'}${of} aún no se confirma. La app lo seguirá enviando.${dontCharge}`
  }
  const rejected = `Tu ${what} no se registró: ${d.detail}`
  return d.atDoor ? withAlreadyCharged(rejected) : rejected
}

/** Lo mismo para Tindivo Entregas (CAX-DE-001): un paso que falló, o que no se sabe si quedó, con la pantalla ya cerrada. */
function courierNoticeText(a: CourierAttempt): string {
  const number = a.shortId ? ` #${a.shortId}` : ''
  const unsure = a.state === 'sent'
  if (a.step === 'release') {
    return unsure
      ? `No sabemos si se soltó la entrega${number}.`
      : `No se soltó la entrega${number}: ${a.detail}`
  }
  const of = number && ` de${number}`
  const what = a.charge
    ? `cobro de la entrega${number}`
    : a.step === 'pick_up'
      ? `recojo de la entrega${number}`
      : a.step === 'deliver'
        ? `entrega${of}`
        : `reporte de «No se pudo»${of}`
  if (unsure)
    return `No sabemos si tu ${what} se registró.${a.charge ? ' No vuelvas a cobrar.' : ''}`
  const rejected = `Tu ${what} no se registró: ${a.detail}`
  return a.charge ? withAlreadyCharged(rejected) : rejected
}

function Notice({
  text,
  persisted,
  about,
  onClose,
}: {
  text: string
  persisted: boolean
  about: string
  onClose: () => void
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-2xl border border-danger/30 bg-danger-soft px-3.5 py-3 text-danger shadow-[0_8px_24px_-8px_rgba(0,0,0,0.25)]"
    >
      <Icon name="error" size={20} filled className="mt-px shrink-0" />
      <p className="min-w-0 flex-1 text-[13px] font-semibold leading-snug">
        {text}
        {/* No se pudo guardar en el teléfono (D-004): que lo sepa antes de cerrar la app. */}
        {!persisted && (
          <span className="mt-1 block font-medium">
            Anótalo: este aviso se borra si cierras la app.
          </span>
        )}
      </p>
      <IconButton
        type="button"
        size="sm"
        onClick={onClose}
        aria-label={`Cerrar aviso ${about}`}
        className="-m-2 shrink-0 text-danger hover:bg-danger/10"
      >
        <Icon name="close" size={18} />
      </IconButton>
    </div>
  )
}

/**
 * Aviso de las entregas sin señal que el servidor no registró (ver `lib/discarded-deliveries.ts`).
 *
 * No se va solo, a diferencia del toast: el pedido sigue abierto en el servidor y el motorizado tiene que hacer algo
 * (volver al pedido y registrar la entrega como corresponde). Se cierra con la X, uno por uno. Va montado en el
 * layout raíz para verse en cualquier pantalla, también en la ficha del pedido. Solo enseña los de la cuenta con
 * sesión, y se repinta al cambiar de sesión (D-005).
 *
 * Debajo, mientras quede una acción heredada de la versión anterior por resolver con esta cuenta, un aviso genérico
 * (D-006): sin número ni datos del pedido, y sin X, porque se va solo cuando la cola la resuelve o el servidor dice
 * que no es suya.
 *
 * También los pasos de Tindivo Entregas (`lib/courier-attempts.ts`), y es quien pregunta por los que no se sabe si quedaron.
 */
export function DiscardedDeliveriesNotice() {
  const [items, setItems] = useState<DiscardedDeliveryNotice[]>([])
  const legacyPending = useLegacyPending()
  const courier = useCourierNotices()

  useEffect(() => {
    const refresh = () => setItems(listDiscardedDeliveries())
    refresh()
    return subscribeDiscardedDeliveries(refresh)
  }, [])

  if (items.length === 0 && courier.length === 0 && !legacyPending) return null

  return (
    <div className="fixed inset-x-3 top-[calc(76px+env(safe-area-inset-top))] z-[95] mx-auto flex max-w-[456px] flex-col gap-2">
      {items.map((d) => (
        <Notice
          key={d.key}
          text={noticeText(d)}
          persisted={d.persisted}
          about={`${d.action === 'release' ? 'del pedido' : 'de la entrega'}${d.shortId ? ` #${d.shortId}` : ''}`}
          onClose={() => dismissDiscardedDelivery(d.key)}
        />
      ))}
      {courier.map((a) => (
        <Notice
          key={a.key}
          text={courierNoticeText(a)}
          persisted={a.persisted}
          about={`de la entrega${a.shortId ? ` #${a.shortId}` : ''}`}
          onClose={() => dismissCourierNotice(a.key)}
        />
      ))}
      {legacyPending && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-2xl border border-warning/30 bg-warning-soft px-3.5 py-3 text-amber-900 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.25)]"
        >
          <Icon name="history" size={20} className="mt-px shrink-0" />
          <p className="min-w-0 flex-1 text-[13px] font-semibold leading-snug">
            Hay una acción guardada de una versión anterior de la app. Si es tuya, revisa tus
            pedidos.
          </p>
        </div>
      )}
    </div>
  )
}
