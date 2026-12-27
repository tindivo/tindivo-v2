'use client'

import { useEffect, useState } from 'react'
import type { Deadline } from '@/features/tracking/lib/deadline'
import { api } from '@/lib/api'

/** Lo que se usa de `GET /customer/orders/{id}`. */
interface OwnOrder {
  status: string
  proofAttempt: number
  currentWait?: { kind: string; totalMinutes: number; remainingSeconds: number } | null
}

const SONDEO_MS = 8000
/** El servidor redondea al segundo de arriba: hasta aquí, un plazo algo más largo que el de antes es el mismo. */
const REDONDEO_MS = 2000

/**
 * Cuánto queda para pagar según el servidor, contado con el reloj monótono (`at` está en la escala de
 * `performance.now()`) desde antes de preguntar, como Android: la hora del celular puede estar mal, y con ella adelantada
 * nadie podría pagar. Ese reloj se para si el celular duerme, así que se vuelve a leer con el sondeo y al volver.
 *
 * `null` si no consta: no se pudo leer nunca, o el servidor no da un plazo de pago para este intento. `orderId`: `null` si
 * el pedido no espera el pago o no es suyo. `attempt` y `since` dicen de qué turno se habla: lo leído en otro no vale.
 */
export function usePaymentWait(
  orderId: string | null,
  attempt: number,
  since: string | null | undefined,
): Deadline | null {
  const turn = `${orderId} ${attempt} ${since}`
  const [read, setRead] = useState<{ turn: string; wait: Deadline | null } | null>(null)

  useEffect(() => {
    if (!orderId) return
    let active = true
    let asked = 0
    let applied = 0
    const load = async () => {
      asked += 1
      const mine = asked
      const from = performance.now()
      let order: OwnOrder
      try {
        order = (await api.get<{ data: OwnOrder }>(`/customer/orders/${orderId}`)).data
      } catch {
        // Lo último que dijo el servidor sigue contando.
        return
      }
      // Contestó tarde: es de otro turno, o ya se aplicó una pregunta posterior.
      if (!active || mine < applied) return
      applied = mine
      const wait = paymentDeadline(order, attempt, from)
      setRead((before) => {
        const old = before?.wait
        const same = old && wait && wait.at >= old.at && wait.at - old.at < REDONDEO_MS
        return { turn, wait: same ? old : wait }
      })
    }
    const reload = () => {
      if (document.visibilityState === 'visible') void load()
    }
    void load()
    const id = setInterval(reload, SONDEO_MS)
    document.addEventListener('visibilitychange', reload)
    return () => {
      active = false
      clearInterval(id)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [orderId, attempt, turn])

  return orderId && read?.turn === turn ? read.wait : null
}

function paymentDeadline(order: OwnOrder, attempt: number, from: number): Deadline | null {
  const wait = order.currentWait
  if (order.status !== 'awaiting_payment' || order.proofAttempt !== attempt) return null
  if (wait?.kind !== 'payment' || !Number.isFinite(wait.remainingSeconds)) return null
  return {
    kind: 'payment',
    at: from + wait.remainingSeconds * 1000,
    totalMs: wait.totalMinutes * 60_000,
  }
}
