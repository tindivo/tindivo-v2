'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  activeDeadline,
  type CountdownView,
  countdownView,
  type Deadline,
} from '@/features/tracking/lib/deadline'
import type { Tracking } from '@/features/tracking/types'

/**
 * El contador del plazo activo, refrescado cada segundo.
 *
 * El intervalo solo existe mientras hay plazo que contar: en `preparing` o
 * `ontheway` no hay ninguno y el hook no monta nada. Tampoco sigue latiendo tras
 * vencer — a partir de ahí el texto es fijo ("Confirmando…") y un tick por
 * segundo solo gastaría batería en el celular del cliente.
 *
 * `useMemo` sobre los tres campos del plazo, y no sobre `data`, porque
 * `useTracking` reemplaza el objeto entero cada 8 segundos con su poll: sin esto
 * el intervalo se desmontaría y volvería a montarse a ese ritmo.
 *
 * `payment`: el plazo de pago del servidor (`use-payment-wait.ts`). Si consta, manda sobre el que se calcula con la hora
 * del celular, y `fromServer` lo dice: solo ese puede esconder cómo pagar.
 */
export function useCountdown(
  data: Tracking | null,
  payment: Deadline | null,
): { view: CountdownView | null; fromServer: boolean } {
  const fromServer = payment !== null
  const raw = payment ?? (data ? activeDeadline(data) : null)
  const kind = raw?.kind ?? null
  const at = raw?.at ?? null
  const totalMs = raw?.totalMs ?? null

  const deadline = useMemo(
    () => (kind && at !== null && totalMs !== null ? { kind, at, totalMs } : null),
    [kind, at, totalMs],
  )

  const [shown, setShown] = useState<{ view: CountdownView | null; fromServer: boolean }>({
    view: null,
    fromServer: false,
  })

  useEffect(() => {
    if (!deadline) {
      setShown({ view: null, fromServer })
      return
    }
    const now = () => (fromServer ? performance.now() : Date.now())
    const show = () => setShown({ view: countdownView(deadline, now()), fromServer })
    show()
    if (deadline.at <= now()) return
    const id = setInterval(show, 1000)
    return () => clearInterval(id)
  }, [deadline, fromServer])

  return shown
}
