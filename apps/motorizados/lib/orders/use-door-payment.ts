'use client'

import { useCallback, useEffect, useReducer, useRef } from 'react'
import { fetchOrderDetail } from '@/lib/orders/detail-cache'
import {
  type DoorEvent,
  type DoorPayment,
  type DoorState,
  doorPayment,
  doorReducer,
  initialDoorState,
  needsRecheck,
  recheckWithTimeout,
} from '@/lib/orders/door-payment'
import { readEpochOf, sessionEpoch } from '@/lib/session-scope'
import type { OrderDetailResponse } from '@/lib/types'
import {
  isDoorConfirmed,
  markDoorConfirmed,
  subscribeDoorConfirmations,
} from './door-confirmations'

const RECHECK_TIMEOUT_MS = 4000

type DoorOrder = OrderDetailResponse['order']

export type RecheckResult = { door: DoorPayment; failed: boolean; aborted: boolean }

/**
 * El cobro en la puerta, siempre al día (dinero).
 *
 * El negocio puede confirmar el ingreso del pago único mientras el motorizado
 * camina, y tanto la tarjeta como la hoja se abrieron con un detalle de antes:
 * sin releer, le harían cobrar de nuevo algo que ya entró.
 *
 * Toda la lógica está en `doorReducer` (puro y probado); este hook solo lo
 * conecta: las respuestas se fusionan contra el estado vigente, nunca contra el
 * de cuando empezó la lectura.
 *
 * - `recheckNow()` repite la relectura (la hoja la usa al pulsar confirmar) y
 *   devuelve la `door` que salió de ese mismo cálculo, más `aborted` si la hoja
 *   ya se desmontó o la sesión cambió mientras se leía (entonces no se envía nada).
 * - `pollMs`: mientras haga falta releer y la pantalla esté visible, relee cada
 *   `pollMs` y al volver a verse (el QR no se queda desactualizado).
 *
 * Si la relectura falla o tarda, se sigue con lo que había y `checkFailed` lo
 * dice: la entrega (y la cola offline) nunca se bloquea por esto.
 *
 * LO CONFIRMADO SE COMPARTE (D-002). La tarjeta y la hoja montan cada una este
 * hook; lo que una vio confirmado se apunta en `door-confirmations` (por pedido y
 * sesión) y la otra nace confirmada, sin releer, aunque sus props sigan viejas.
 */
export function useDoorPayment(
  order: DoorOrder,
  opts: { pollMs?: number } = {},
): {
  door: DoorPayment
  checking: boolean
  checkFailed: boolean
  recheckNow: () => Promise<RecheckResult>
} {
  const [state, dispatch] = useReducer(doorReducer, order, (o): DoorState => {
    const fromProps = doorPayment(o)
    // Otra vista de esta sesión ya vio la confirmación: se nace en ella.
    if (fromProps.mode === 'collect' && !o.isManual && isDoorConfirmed(o.id)) {
      return initialDoorState({ mode: 'confirmed_by_business', proof: fromProps.proof })
    }
    return { ...initialDoorState(fromProps), checking: needsRecheck(o) }
  })
  // Espejo síncrono del estado: el reducer es determinista, así que aplicar el
  // mismo evento aquí y en `dispatch` los mantiene iguales sin esperar al render.
  const stateRef = useRef(state)
  const orderRef = useRef(order)
  orderRef.current = order
  const mounted = useRef(true)
  const orderId = order.id
  /** La sesión en que se montó la vista: la época de sus props si la lectura no la trae apuntada. */
  const viewEpoch = useRef(sessionEpoch())

  const send = useCallback((event: DoorEvent) => {
    stateRef.current = doorReducer(stateRef.current, event)
    dispatch(event)
  }, [])

  // Lo que la otra vista confirme mientras esta sigue montada, también vale.
  useEffect(() => {
    const adopt = () => {
      if (stateRef.current.door.mode !== 'collect' || orderRef.current.isManual) return
      if (!isDoorConfirmed(orderId)) return
      send({
        type: 'props',
        door: { mode: 'confirmed_by_business', proof: stateRef.current.door.proof },
      })
    }
    adopt()
    return subscribeDoorConfirmations(adopt)
  }, [orderId, send])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // El detalle cambió (otra lectura trajo la confirmación, la captura…): se
  // recalcula desde él, sin que lo confirmado retroceda por un dato viejo.
  useEffect(() => {
    const door = doorPayment(order)
    send({ type: 'props', door })
    // Con la época de la LECTURA que trajo el detalle, no con la vigente (revisión ajena del lote D, punto 3): un
    // detalle leído con A en una vista que sigue montada con B no cuenta como visto por B.
    if (door.mode === 'confirmed_by_business') {
      markDoorConfirmed(order.id, readEpochOf(order) ?? viewEpoch.current)
    }
  }, [
    order.paymentIntent,
    order.paymentVerifiedAt,
    order.hasPaymentProof,
    order.paymentProofStatus,
    order.isManual,
    send,
  ])

  const recheckNow = useCallback(async (): Promise<RecheckResult> => {
    // Ya confirmado (por props o por otra vista): no hay nada que releer.
    if (!needsRecheck(orderRef.current) || stateRef.current.door.mode !== 'collect') {
      return { door: stateRef.current.door, failed: false, aborted: !mounted.current }
    }
    send({ type: 'recheck_start' })
    const gen = stateRef.current.gen
    // La sesión en que sale la lectura: si vuelve en otra, no se comparte.
    const epoch = sessionEpoch()
    const { door: fresh, failed } = await recheckWithTimeout(
      stateRef.current.door,
      () => fetchOrderDetail(orderId, { fresh: true }).then((d) => doorPayment(d.order)),
      RECHECK_TIMEOUT_MS,
    )
    // UNA RESPUESTA DE OTRA SESIÓN NO SE MIRA (D-005, R2 de la versión final). Se rechaza ANTES de tocar el reducer o
    // de devolverle algo a la hoja: con la vista montada durante A→B, la lectura que salió con A no puede pintar
    // «No cobres nada» ni continuar la entrega. Solo se deja de esperar, y la hoja no envía (`aborted`).
    if (sessionEpoch() !== epoch) {
      send({ type: 'recheck_dropped', gen })
      return { door: stateRef.current.door, failed: false, aborted: true }
    }
    const done: DoorEvent = { type: 'recheck_done', gen, door: fresh, failed }
    const next = doorReducer(stateRef.current, done)
    send(done)
    if (fresh.mode === 'confirmed_by_business') markDoorConfirmed(orderId, epoch)
    return {
      door: next.door,
      failed: failed && next.door.mode === 'collect',
      aborted: !mounted.current,
    }
  }, [orderId, send])

  // Al montar: solo el pago único que aún se cobra.
  useEffect(() => {
    if (needsRecheck(orderRef.current)) void recheckNow()
  }, [])

  const polling = opts.pollMs != null && needsRecheck(order)
  const pollMs = opts.pollMs
  useEffect(() => {
    if (!polling || !pollMs) return
    const tick = () => {
      if (document.visibilityState === 'visible' && !stateRef.current.checking) void recheckNow()
    }
    const id = setInterval(tick, pollMs)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [polling, pollMs, recheckNow])

  return { door: state.door, checking: state.checking, checkFailed: state.checkFailed, recheckNow }
}
