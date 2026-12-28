'use client'

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  attendCourier,
  type CourierAttempt,
  courierCharge,
  courierNotices,
  courierSeen,
  courierStep,
  hasOpenCourierAttempts,
  reconcileCourierAttempts,
  subscribeCourierAttempts,
} from '@/lib/courier-attempts'
import { subscribeSessionScope } from '@/lib/session-scope'

/** Lo apuntado de esa entrega, el cobro aparte de los demás pasos, y lo que el servidor dijo de ella al preguntarle, al día. */
export function useCourierAttempt(orderId: string) {
  const raw = useSyncExternalStore(
    subscribeCourierAttempts,
    () => JSON.stringify([courierCharge(orderId), courierStep(orderId)]),
    () => '[null,null]',
  )
  const known = useSyncExternalStore(
    subscribeCourierAttempts,
    () => courierSeen(orderId),
    () => null,
  )
  const [charge, step] = useMemo(
    () => JSON.parse(raw) as [CourierAttempt | null, CourierAttempt | null],
    [raw],
  )
  return { charge, step, known }
}

/** Mientras `active`, esta pantalla ya dice lo que pasa con esa entrega: el aviso general no lo repite. */
export function useAttendCourier(orderId: string, active: boolean): void {
  useEffect(() => (active ? attendCourier(orderId) : undefined), [orderId, active])
}

const ASK_MS = 5000

/** Los avisos de Entregas. Vive en el layout raíz, y por eso también es quien pregunta por lo que falta saber. */
export function useCourierNotices(): ReturnType<typeof courierNotices> {
  const raw = useSyncExternalStore(
    subscribeCourierAttempts,
    () => JSON.stringify(courierNotices()),
    () => '[]',
  )
  useEffect(() => {
    const askNow = () => {
      if (document.visibilityState === 'visible' && hasOpenCourierAttempts()) {
        void reconcileCourierAttempts()
      }
    }
    askNow()
    // Al arrancar aún no se sabe de quién es la sesión.
    const offSession = subscribeSessionScope(askNow)
    const timer = window.setInterval(askNow, ASK_MS)
    window.addEventListener('online', askNow)
    document.addEventListener('visibilitychange', askNow)
    return () => {
      offSession()
      window.clearInterval(timer)
      window.removeEventListener('online', askNow)
      document.removeEventListener('visibilitychange', askNow)
    }
  }, [])
  return useMemo(() => JSON.parse(raw) as ReturnType<typeof courierNotices>, [raw])
}
