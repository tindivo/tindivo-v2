'use client'

import { useEffect, useState } from 'react'
import type { Deadline } from '@/features/tracking/lib/deadline'
import { apiFor } from '@/lib/api'

/** Lo que se usa de `GET /customer/orders/{id}`. */
interface OwnOrder {
  status: string
  proofAttempt: number
  currentWait?: { kind: string; totalMinutes: number; remainingSeconds: number } | null
}

const SONDEO_MS = 8000
/** El servidor redondea al segundo de arriba: hasta aquí, un plazo algo más largo que el de antes es el mismo. */
const REDONDEO_MS = 2000
/** Lo que se espera a la primera respuesta: con mala señal no se deja a nadie sin ver cómo pagar. */
const TOPE_MS = 3000

/**
 * Cuánto queda para pagar según el servidor, contado con el reloj monótono (`at` está en la escala de
 * `performance.now()`) desde antes de preguntar, como Android: la hora del celular puede estar mal, y con ella adelantada
 * nadie podría pagar. Ese reloj se para si el celular duerme, así que se vuelve a leer con el sondeo y al volver.
 *
 * `wait`: `null` si no consta. Una vez vencido no se deshace con una respuesta sin plazo (el pedido ya se canceló o tiene
 * captura y el seguimiento va atrás, o el servidor no pudo leer los plazos): lo levantan un plazo nuevo u otro turno, como
 * en Android. `pending`: todavía no contesta la primera vez.
 *
 * `over`: el servidor confirmó que ya no espera el pago (en revisión, cancelado, el que sea). No es lo mismo que no
 * saberlo: no lo dice un fallo de lectura, y ningún fallo ni respuesta posterior lo deshace en este turno, aunque el
 * seguimiento público siga atrás. Lo levanta otro turno.
 *
 * `orderId`: `null` si el pedido no espera el pago o no es suyo. `account`: la cuenta que abrió la pantalla; con la sesión
 * de otra no se pide. `attempt` y `since` dicen de qué turno se habla: lo leído en otro no vale.
 */
export function usePaymentWait(
  orderId: string | null,
  account: string | null,
  attempt: number,
  since: string | null | undefined,
): { wait: Deadline | null; pending: boolean; over: boolean } {
  const turn = `${orderId} ${attempt} ${since}`
  const [read, setRead] = useState<{ turn: string; wait: Deadline | null; over: boolean } | null>(
    null,
  )

  useEffect(() => {
    if (!orderId || !account) return
    const api = apiFor(account)
    let active = true
    let asked = 0
    let applied = 0
    /** Sin respuesta: lo último que dijo el servidor sigue contando y, si no dijo nada, no consta. */
    const unknown = () => {
      if (active)
        setRead((before) => (before?.turn === turn ? before : { turn, wait: null, over: false }))
    }
    const load = async () => {
      asked += 1
      const mine = asked
      const from = performance.now()
      let order: OwnOrder
      try {
        order = (await api.get<{ data: OwnOrder }>(`/customer/orders/${orderId}`)).data
      } catch {
        unknown()
        return
      }
      // Contestó tarde: es de otro turno, o ya se aplicó una pregunta posterior.
      if (!active || mine < applied) return
      applied = mine
      const wait = paymentDeadline(order, attempt, from)
      const now = performance.now()
      const ended = Boolean(order.status) && order.status !== 'awaiting_payment'
      setRead((before) => {
        const old = before?.turn === turn ? before.wait : null
        const over = ended || (before?.turn === turn && before.over)
        const same = wait
          ? old && wait.at >= old.at && wait.at - old.at < REDONDEO_MS
          : old && old.at <= now
        return { turn, wait: same ? old : wait, over }
      })
    }
    const reload = () => {
      if (document.visibilityState === 'visible') void load()
    }
    void load()
    const id = setInterval(reload, SONDEO_MS)
    const limit = setTimeout(unknown, TOPE_MS)
    document.addEventListener('visibilitychange', reload)
    return () => {
      active = false
      clearInterval(id)
      clearTimeout(limit)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [orderId, account, attempt, turn])

  if (!orderId || !account) return { wait: null, pending: false, over: false }
  if (read?.turn !== turn) return { wait: null, pending: true, over: false }
  return { wait: read.wait, pending: false, over: read.over }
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
