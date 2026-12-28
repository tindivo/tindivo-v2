'use client'

import { Button } from '@tindivo/ui'
import { useEffect, useState } from 'react'
import { useDriverTimers } from '@/hooks/use-queue-lead'
import { useKnownDoorPayment } from '@/lib/orders/door-confirmations'
import { minutesText } from '@/lib/orders/no-show'
import type { OrderDetailResponse } from '@/lib/types'

/** Lo que tarda en poder tocarse: el segundo toque de un doble toque no confirma nada. */
export const NO_SHOW_ARM_MS = 600

/**
 * «El cliente no salió»: lo que pasa si se reporta, y la confirmación. Reportar cancela el pedido y, si nadie confirmó
 * el pago, le deja una falta al cliente, así que nunca sale con un solo toque. La usan la hoja de cobro y la ficha
 * (textos aprobados por Jesús, 2026-12-26 y 2026-12-27; el plazo es el que exige el servidor, CAX-DE-005).
 *
 * Sustituye al botón que la abrió, y el rojo no puede quedar bajo ese mismo dedo: el texto ocupa arriba el alto de un
 * botón y «Cancelar» va el último, así que no coincide ni si la pantalla crece hacia abajo (la ficha) ni hacia arriba
 * (la hoja, que se queda desplazada hasta el final). Por si acaso, además, tarda `NO_SHOW_ARM_MS` en activarse.
 */
export function NoShowConfirm({
  order,
  busy = false,
  onConfirm,
  onCancel,
}: {
  order: OrderDetailResponse['order']
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), NO_SHOW_ARM_MS)
    return () => clearTimeout(timer)
  }, [])

  // Misma regla que `advance_order` (0306): sin falta solo con `payment_verified_at`; un prepago manual no lo tiene.
  // Vale también la confirmación que esta sesión ya vio aunque las props sigan viejas (D-003).
  const known = useKnownDoorPayment(order).mode === 'confirmed_by_business'
  const paid = order.paymentVerifiedAt != null || known
  const { noShowWaitMinutes } = useDriverTimers()

  return (
    <div>
      <p className="min-h-12 text-body text-ink">
        {paid
          ? `Espera ${noShowWaitMinutes} min e intenta contactar. Este pedido ya está pagado, así que no le queda ninguna falta al cliente.`
          : `Espera ${minutesText(noShowWaitMinutes)} y llámalo. Si lo reportas, al cliente le queda una falta.`}
      </p>
      {/* Uno debajo del otro: juntos, «Sí, el cliente no salió» no cabe a 360 de ancho. */}
      <div className="mt-3 flex flex-col gap-2">
        <Button
          variant="danger"
          size="lg"
          className="w-full"
          disabled={busy || !ready}
          onClick={onConfirm}
        >
          Sí, el cliente no salió
        </Button>
        <Button variant="outline" size="lg" className="w-full" disabled={busy} onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </div>
  )
}
