'use client'

import { cn, Icon } from '@tindivo/ui'
import { useEffect, useState } from 'react'
import { setPaymentChangeListener } from '@/lib/payment-change-bus'

// El pub/sub en sí vive en `lib/payment-change-bus.ts`, y no aquí: ver por qué
// en su cabecera. Este host solo se suscribe.
//
// UN HOST APARTE, Y NO EL DE ÉXITO. El toast verde es una confirmación de algo
// que la cajera ACABA de pedir con el dedo — 3s bastan porque ya sabe qué
// esperar. Esto es lo contrario: una noticia que nadie pidió, sobre dinero que
// va a entrar distinto de lo pactado, y que además viene con un pitido para
// que se note aunque la cajera esté mirando otra pantalla. Se queda más tiempo
// y se ve claramente distinto (ámbar, no verde) para que no se lea como un
// "listo, seguimos" cualquiera.
//
// También lleva el «este pedido ya estaba registrado» de Nuevo pedido: otra noticia de dinero que hay que leer en el
// tablero, después de navegar.

/** Lo que se queda cada aviso en pantalla. */
const VISIBLE_MS = 6000

/**
 * Host único, en el chrome persistente, igual que `SuccessToastHost`. Los avisos van en fila: el siguiente espera a que
 * termine el que se está leyendo, y no se pierde ninguno. La fila es del montaje, y el chrome se monta de nuevo con cada
 * cuenta: la siguiente no hereda avisos.
 */
export function PaymentChangeAlertHost() {
  const [queue, setQueue] = useState<{ text: string; id: string }[]>([])
  const alert = queue[0]
  const [shown, setShown] = useState(false)

  useEffect(() => {
    setPaymentChangeListener((text) => {
      setQueue((q) => [...q, { text, id: crypto.randomUUID() }])
    })
    return () => setPaymentChangeListener(null)
  }, [])

  useEffect(() => {
    if (!alert) return
    const timer = setTimeout(() => setQueue((q) => q.slice(1)), VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [alert])

  useEffect(() => {
    if (!alert) {
      setShown(false)
      return
    }
    setShown(false)
    const raf = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(raf)
  }, [alert])

  if (!alert) return null
  return (
    <div
      key={alert.id}
      role="status"
      className={cn(
        // `top-[112px]`, no los `62px` del toast de éxito: los dos hosts son
        // independientes y pueden coincidir (una acción de la cajera Y un
        // motorizado cambiando el cobro casi al mismo tiempo); con el mismo
        // offset uno taparía al otro en vez de apilarse.
        'pointer-events-none fixed left-1/2 top-[112px] z-[300] flex w-max max-w-[min(92vw,34rem)] -translate-x-1/2 items-center gap-2 rounded-3xl border border-amber-300 bg-amber-400 px-4 py-2.5 text-sm font-bold text-amber-950 shadow-[0_8px_24px_-6px_rgba(217,119,6,0.55)] transition-[transform,opacity] duration-200',
        shown ? 'translate-y-0 opacity-100' : '-translate-y-2.5 opacity-0',
      )}
      style={{
        transitionTimingFunction: 'cubic-bezier(0.16,1,0.3,1), ease',
      }}
    >
      <Icon name="priority_high" size={18} filled />
      {/* Sin recortar: el final del texto dice qué hacer. */}
      <span>{alert.text}</span>
    </div>
  )
}
