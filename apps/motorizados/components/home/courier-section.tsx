'use client'

import { ApiError } from '@tindivo/api-client'
import type { CourierStatus, DriverCourierOrderView } from '@tindivo/contracts'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { useAttendCourier, useCourierAttempt } from '@/hooks/use-courier-attempts'
import { useMounted } from '@/hooks/use-mounted'
import { courierFailureTold, courierView } from '@/lib/courier-attempts'
import { rememberOpened } from '@/lib/go-home'
import { createDriverAudioTrigger } from '@/lib/sound'
import { CourierCard, isPicked } from './courier-card'
import {
  chargeText,
  errorText,
  needsPayment,
  PaymentSheet,
  ProblemSheet,
  sendStep,
  stepErrorText,
} from './courier-steps'
import { type LeftAction, type RightAction, SwipeCard } from './swipe-card'

/**
 * Tindivo Entregas en el tablero del motorizado (MVP, Docs/Entregas/mvp-entregas-v1.md §4, en git: fd44b16).
 *
 * MISMA MANO QUE LA COMIDA: la tarjeta se arrastra a la derecha para avanzar
 * (Aceptar → Ya recogí → Entregado) y a la izquierda para «No se pudo», y
 * tocándola se abre su ficha, `/entrega/[id]`, con los mismos pasos en
 * botones. Cada paso es UNA transacción en la base (`driver_courier_step`,
 * 0235) e idempotente: si la conexión se corta, volver a intentarlo es seguro.
 *
 * La comida manda por REGLA DE OPERACIÓN, no por software: si hay comida
 * lista para recoger, va primero; una entrega ya recogida se termina antes.
 */

// ── En espera ───────────────────────────────────────────────────────────────

/**
 * Una entrega por aceptar. Va SUELTA, no en una lista propia: la bandeja la
 * intercala con la comida por su reloj (`interleaveByTime`).
 */
export function CourierAvailableItem({
  order,
  blockedReason,
  hint = false,
  onChanged,
}: {
  order: DriverCourierOrderView
  /** Ya tiene el máximo de entregas: la tarjeta no cede y dice por qué. */
  blockedReason?: string
  hint?: boolean
  onChanged: () => void
}) {
  const router = useRouter()
  const card = (
    <CourierCard
      order={order}
      variant="available"
      blockedReason={blockedReason}
      onOpen={() => {
        rememberOpened(order.id)
        router.push(`/entrega/${order.id}`)
      }}
    />
  )

  // Bloqueada no cede ni un píxel: ya dice por qué con el candado.
  if (blockedReason) return <div>{card}</div>

  return (
    <SwipeCard
      hint={hint}
      right={{
        mode: 'confirm',
        verb: 'Aceptar',
        doing: 'Aceptando…',
        done: 'Es tuya',
        icon: 'check_circle',
        tone: 'green',
        armSound: () => createDriverAudioTrigger('orderTaken'),
        // Con 'stale' la sesión cambió: ni «Es tuya» ni se refresca la bandeja de otra cuenta.
        commit: async () =>
          (await sendStep(order, { step: 'accept' })) === 'stale' ? false : undefined,
        onDone: onChanged,
        failure: (err) => {
          if (!(err instanceof ApiError)) return null
          // Si se la llevó otro, la tarjeta sobra en esta bandeja.
          const after = err.status === 409 ? onChanged : undefined
          return { text: errorText(err, 'No se pudo aceptar'), tone: 'danger', after }
        },
      }}
    >
      {card}
    </SwipeCard>
  )
}

/** El motivo del candado, o nada si aún cabe otra entrega. */
export function courierBlockedReason(mineCount: number, maxActive: number): string | undefined {
  return mineCount >= maxActive ? `Ya tienes ${mineCount} entregas · termina una` : undefined
}

// ── Míos ────────────────────────────────────────────────────────────────────

type Sheet = 'problem' | { payment: 'pick_up' | 'deliver' } | null

/** Una entrega mía, intercalada con la comida en «Míos». */
export function CourierMineItem({
  order: fromBoard,
  hint = false,
  onChanged,
}: {
  order: DriverCourierOrderView
  hint?: boolean
  onChanged: () => Promise<void> | void
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sheet, setSheet] = useState<Sheet>(null)
  /**
   * El paso ya dado, pintado ANTES de que el servidor conteste: «Ya recogí»
   * cambia la tarjeta al soltar, como en la comida. Se borra cuando el
   * tablero recargado ya lo trae, o se deshace si el servidor lo rechaza.
   */
  const [patched, setPatched] = useState<CourierStatus | null>(null)
  const { attempt, known } = useCourierAttempt(fromBoard.id)
  const order = courierView(patched ? { ...fromBoard, status: patched } : fromBoard, attempt, known)
  const picked = isPicked(order)
  const mounted = useMounted()
  useAttendCourier(order.id, sheet !== null)

  /** El cobro que falló o que no se sabe si quedó, también si se tocó en otra pantalla o antes de recargar. */
  const collected = order.transportCollected
  const charge = attempt?.charge && !busy && !collected ? attempt : null
  const unsure = charge?.state === 'sent' && charge.acceptedAt === order.acceptedAt
  // Quedó, y se supo al preguntar: la hoja ya no tiene nada que cobrar.
  useEffect(() => {
    if (!collected) return
    setError(null)
    setSheet((open) => (open !== null && typeof open === 'object' ? null : open))
  }, [collected])

  /** Un gesto sin hoja: la tarjeta ya dice el fallo, y no hace falta repetirlo en un aviso. */
  async function told<T>(step: Promise<T>): Promise<T> {
    try {
      return await step
    } catch (err) {
      if (mounted.current) courierFailureTold(order.id)
      throw err
    }
  }

  /**
   * Recogido sin cobro: se pinta ya y el POST corre detrás. Lanza si falla; con la
   * sesión cambiada devuelve `false` y el gesto no celebra.
   */
  async function pickUpNow(): Promise<false | undefined> {
    setPatched('picked_up')
    try {
      if ((await told(sendStep(order, { step: 'pick_up' }))) === 'stale') return false
      await onChanged()
      return undefined
    } finally {
      setPatched(null)
    }
  }

  /** Un paso desde una hoja: el error se queda en la hoja. */
  async function run(body: Parameters<typeof sendStep>[1]): Promise<boolean> {
    setBusy(true)
    setError(null)
    try {
      // La sesión cambió: la hoja no se cierra como si hubiera salido bien.
      return (await sendStep(order, body)) === 'ok'
    } catch (err) {
      setError(stepErrorText(err, body))
      if (mounted.current) courierFailureTold(order.id)
      // El servidor la negó: lo que se ve ya no es lo que hay.
      if (err instanceof ApiError) void onChanged()
      return false
    } finally {
      setBusy(false)
      await onChanged()
    }
  }

  function open(next: Sheet) {
    setError(null)
    setSheet(next)
  }

  const left: LeftAction = {
    verb: 'No se pudo',
    icon: 'block',
    tone: 'danger',
    onCommit: () => open('problem'),
  }

  const right: RightAction = !picked
    ? needsPayment(order, 'pick_up')
      ? {
          mode: 'open',
          verb: 'Ya recogí',
          icon: 'shopping_bag',
          tone: 'orange',
          commit: () => open({ payment: 'pick_up' }),
        }
      : {
          mode: 'optimistic',
          verb: 'Ya recogí',
          icon: 'shopping_bag',
          tone: 'orange',
          commit: pickUpNow,
        }
    : needsPayment(order, 'deliver')
      ? {
          mode: 'open',
          verb: 'Entregado',
          icon: 'check_circle',
          tone: 'green',
          commit: () => open({ payment: 'deliver' }),
        }
      : {
          // Entregada sale de «Míos»: la tarjeta se va, como al tomar.
          mode: 'confirm',
          verb: 'Entregado',
          doing: 'Guardando…',
          done: 'Entregada',
          icon: 'check_circle',
          tone: 'green',
          commit: async () =>
            (await told(sendStep(order, { step: 'deliver' }))) === 'stale' ? false : undefined,
          onDone: () => void onChanged(),
        }

  const card = (
    <CourierCard
      order={order}
      variant={order.status === 'delivered' ? 'delivered' : 'mine'}
      unsure={unsure}
      onOpen={() => {
        rememberOpened(order.id)
        router.push(`/entrega/${order.id}`)
      }}
    />
  )
  // Sin saber si el cobro quedó no se ofrece otra vez; entregada, tampoco queda nada que hacer.
  if (sheet === null && !busy && (unsure || order.status === 'delivered')) return card

  return (
    <>
      <SwipeCard right={right} left={left} hint={hint} hintKey="tindivo.drv.swipehint.mine.v1">
        {card}
      </SwipeCard>

      {sheet !== null && typeof sheet === 'object' && (
        <PaymentSheet
          fee={order.feeAmount}
          error={charge ? chargeText(charge) : error}
          busy={busy || unsure}
          // Cerrada a medio envío, el fallo no se vería y al reabrirla se ofrecería cobrar otra vez.
          onClose={() => {
            if (!busy) setSheet(null)
          }}
          onPick={async (method) => {
            if (await run({ step: sheet.payment, paymentMethod: method })) setSheet(null)
          }}
        />
      )}
      {sheet === 'problem' && (
        <ProblemSheet
          order={order}
          error={error}
          busy={busy}
          onClose={() => setSheet(null)}
          onRelease={async () => {
            if (await run({ step: 'release' })) setSheet(null)
          }}
          onFail={async (reason) => {
            if (await run({ step: 'fail', failReason: reason })) setSheet(null)
          }}
        />
      )}
    </>
  )
}
