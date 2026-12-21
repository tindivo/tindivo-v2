'use client'

import { useEffect, useState } from 'react'
import { hasQueuedWork, reconcileOptimistic } from '@/lib/offline-queue'
import { sessionOwner, subscribeSessionScope } from '@/lib/session-scope'
import { flushQueue } from '@/lib/transitions'

/** Estado online/offline del dispositivo + flush de la cola al reconectar. */
export function useOnline(): { online: boolean; justRestored: boolean } {
  const [online, setOnline] = useState(true)
  const [justRestored, setJustRestored] = useState(false)

  useEffect(() => {
    setOnline(navigator.onLine)
    // Al arrancar, barrer los optimistas sin transición detrás. Cubre al que ya
    // se quedó con uno pegado de una sesión anterior: sin esto, ese pedido
    // seguiría invisible aunque la cola esté vacía y no haya nada que
    // reintentar, y solo se arreglaba borrando el localStorage a mano.
    reconcileOptimistic()
    if (navigator.onLine && hasQueuedWork()) void flushQueue()
    // Al arrancar, el dueño de la sesión aún no se sabe (lo resuelve
    // `SessionScopeBinder`) y la cola solo envía lo del dueño: se vuelve a
    // intentar en cuanto haya uno, sin esperar al siguiente sondeo. También si
    // solo hay algo heredado de la versión anterior: hay que preguntar de quién
    // es (D-006).
    let hadOwner = sessionOwner() != null
    const offSession = subscribeSessionScope(() => {
      const hasOwner = sessionOwner() != null
      if (hasOwner && !hadOwner && navigator.onLine && hasQueuedWork()) void flushQueue()
      hadOwner = hasOwner
    })

    let hideTimer: ReturnType<typeof setTimeout> | undefined
    const onOnline = () => {
      setOnline(true)
      setJustRestored(true)
      void flushQueue()
      clearTimeout(hideTimer)
      hideTimer = setTimeout(() => setJustRestored(false), 2500)
    }
    const onOffline = () => {
      setOnline(false)
      setJustRestored(false)
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      clearTimeout(hideTimer)
      offSession()
    }
  }, [])

  return { online, justRestored }
}
