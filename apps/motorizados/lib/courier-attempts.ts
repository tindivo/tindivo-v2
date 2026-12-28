'use client'

import { ApiError, DEFAULT_TIMEOUT_MS } from '@tindivo/api-client'
import {
  COURIER_STATUSES,
  type DriverCourierDetail,
  type DriverCourierOrderView,
  type DriverCourierStepRequest,
} from '@tindivo/contracts'
import { apiWithToken } from './api'
import { endDirect, isDirectInFlight, startDirect } from './direct-actions'
import { createEntryStore } from './entry-store'
import { takePlace } from './offline-queue'
import { sessionEpoch, sessionOwner, subscribeSessionScope } from './session-scope'
import { captureTouch, isUndecided, signerForTouch, type Touch } from './transitions'

/**
 * LO QUE SE TOCÓ EN UNA ENTREGA, FUERA DE LA PANTALLA (CAX-DE-001).
 *
 * El resultado de un paso vivía en la ficha que lo envió: si el motorizado cobraba y salía antes de la respuesta, el fallo
 * no se veía en ningún sitio y al volver se ofrecía cobrar otra vez. Aquí se apunta ANTES de enviar, a nombre de quien
 * tocó, y se queda hasta saber qué pasó. Usa las piezas de la comida: una clave por apunte (`entry-store.ts`), lo que
 * viaja desde cualquier pestaña (`direct-actions.ts`) y el aviso que no se va solo (`discarded-deliveries-notice.tsx`).
 *
 * NO ES UNA COLA, a diferencia de la comida: NUNCA REENVÍA. Los pasos de Entregas no llevan clave de idempotencia, y un
 * cobro repetido lo decide la persona. Solo se le PREGUNTA al servidor cómo está la entrega (`reconcileCourierAttempts`).
 * Mientras no se sepa, ninguna pantalla vuelve a ofrecer ese cobro.
 *
 * SI SE RECARGA O SE CIERRA LA APP CON EL ENVÍO EN CURSO, el apunte sigue en el teléfono y al abrirla se pregunta. Como el
 * envío pudo salir justo antes, un «no está cobrada» no cuenta hasta que deja de contar como en camino (45 s).
 *
 * Solo lo del cobro frena la pantalla. Los demás pasos se apuntan para avisar si fallan sin que nadie lo vea.
 */

export interface CourierAttempt {
  key: string
  orderId: string
  shortId: string | null
  step: 'pick_up' | 'deliver' | 'fail' | 'release'
  /** Llevaba el cobro. Con qué método no se guarda: lo dice el servidor (CAX-DE-002). */
  charge: boolean
  /** El viaje en que se tocó: si la soltó y la volvió a aceptar, es otro. */
  acceptedAt: string | null
  ownerId: string
  /** Cuándo se tocó (ms). */
  at: number
  /**
   * - `sent`: no se sabe si quedó.
   * - `done`: el servidor la registró, pero aún no se ha releído (solo con cobro: falta saber el método).
   * - `failed`: no quedó. `detail` dice por qué.
   */
  state: 'sent' | 'done' | 'failed'
  detail?: string
  /** Lo negó el servidor, o no llegó a salir: ya no puede entrar tarde. */
  final?: true
  /** Cerró el aviso sin que aún se supiera. Sigue frenando el cobro. */
  hidden?: true
}

const NOT_SAVED = 'No se pudo guardar. Intenta de nuevo.'
/** Un envío dado por fallido puede entrar tarde: se sigue preguntando este rato. */
const LATE_MS = 5 * 60_000

const store = createEntryStore<CourierAttempt>({
  prefix: 'tindivo.drv.courier-attempts.v1:',
  // No hubo formato anterior: esa clave nunca existe.
  v1Key: 'tindivo.drv.courier-attempts.v0',
  time: (a) => a.at,
})
/** Lo que `localStorage` no aceptó: vale en esta pestaña. */
const memory = new Map<string, CourierAttempt>()
/** Lo que esta pestaña está enviando. */
const sending = new Set<string>()
/** Lo último que el servidor dijo de cada entrega al preguntarle. De la sesión, como `door-confirmations.ts`. */
const seen = new Map<string, DriverCourierOrderView>()
/** Las entregas cuya pantalla ya dice lo que pasa: ahí el aviso sobra. */
const attended = new Map<string, number>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const l of listeners) l()
}

let epochSeen = sessionEpoch()
subscribeSessionScope(() => {
  if (sessionEpoch() !== epochSeen) seen.clear()
  epochSeen = sessionEpoch()
  notify()
})

export function subscribeCourierAttempts(listener: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (store.owns(e.key)) listener()
  }
  listeners.add(listener)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

function put(attempt: CourierAttempt): void {
  if (store.put(attempt)) memory.delete(attempt.key)
  else memory.set(attempt.key, attempt)
}

function drop(key: string): void {
  memory.delete(key)
  store.drop(key)
}

/** Los de la cuenta con sesión; sin sesión, ninguno. */
function mine(): CourierAttempt[] {
  const owner = sessionOwner()
  if (owner == null) return []
  const all = new Map([...store.all(), ...memory.values()].map((a) => [a.key, a]))
  return [...all.values()].filter((a) => a.ownerId === owner)
}

/** El de esa entrega, el último. */
export function courierAttempt(orderId: string): CourierAttempt | null {
  return mine().findLast((a) => a.orderId === orderId) ?? null
}

/** Lo que el servidor dijo de esa entrega al preguntarle, si se le preguntó. */
export function courierSeen(orderId: string): DriverCourierOrderView | null {
  return seen.get(orderId) ?? null
}

export interface CourierAttemptHandle {
  /** Ya se sabe a nombre de quién sale, si al tocar aún no se sabía. */
  owned: (ownerId: string) => void
  ok: () => void
  /** `sent`: llegó a salir. Lo que no salió, o negó el servidor, no quedó; lo demás no se sabe. */
  failed: (err: unknown, sent: boolean) => void
}

/** Apunta el paso antes de enviarlo. Sustituye al anterior de esa entrega. */
export function startCourierAttempt(
  order: { id: string; shortId?: string; acceptedAt: string | null },
  request: DriverCourierStepRequest & { step: CourierAttempt['step'] },
  ownerId: string | null,
): CourierAttemptHandle {
  const key = crypto.randomUUID()
  let current: Omit<CourierAttempt, 'ownerId'> & { ownerId: string | null } = {
    key,
    orderId: order.id,
    shortId: order.shortId ?? null,
    step: request.step,
    charge: request.paymentMethod != null,
    acceptedAt: order.acceptedAt,
    ownerId,
    at: Date.now(),
    state: 'sent',
  }
  const save = (patch: Partial<CourierAttempt>) => {
    current = { ...current, ...patch }
    // Sin dueño no se le puede enseñar a nadie: lo dice solo la pantalla.
    if (current.ownerId) put(current as CourierAttempt)
    notify()
  }
  for (const old of [...store.all(), ...memory.values()]) {
    if (old.orderId === order.id && old.ownerId === ownerId) drop(old.key)
  }
  sending.add(key)
  startDirect({ key, orderId: order.id, action: `courier:${request.step}`, ts: takePlace() })
  save({})

  const end = () => {
    sending.delete(key)
    endDirect(key)
  }
  return {
    owned: (id) => {
      if (!current.ownerId) save({ ownerId: id })
    },
    ok: () => {
      end()
      if (!current.charge) {
        drop(key)
        return notify()
      }
      save({ state: 'done' })
      void reconcileCourierAttempts()
    },
    failed: (err, sent) => {
      end()
      const detail = err instanceof ApiError ? (err.problem.detail ?? err.message) : NOT_SAVED
      if (!sent || (err instanceof ApiError && !isUndecided(err))) {
        return save({ state: 'failed', final: true, detail })
      }
      save({ state: 'sent', detail })
      void reconcileCourierAttempts()
    },
  }
}

/** La pantalla que lo envió sigue ahí y ya dijo el fallo. Lo del cobro se queda: hay que recordarlo al volver a cobrar. */
export function courierFailureTold(orderId: string): void {
  const attempt = courierAttempt(orderId)
  if (!attempt || attempt.charge) return
  drop(attempt.key)
  notify()
}

// ── Preguntarle al servidor ─────────────────────────────────────────────────

/**
 * Quién firma, con el plazo de una petición: con el token vencido y sin señal, leer la sesión lo renueva y reintenta sin
 * tope. Pasado el plazo falla, y lo que se lea después no se usa.
 */
export async function signerInTime(touch: Touch): ReturnType<typeof signerForTouch> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('La sesión no se pudo leer a tiempo')),
      DEFAULT_TIMEOUT_MS,
    )
  })
  try {
    return await Promise.race([signerForTouch(touch), late])
  } finally {
    clearTimeout(timer)
  }
}

const rank = (o: Pick<DriverCourierOrderView, 'status'>) => COURIER_STATUSES.indexOf(o.status)
const PICKED = COURIER_STATUSES.indexOf('picked_up')

/** ¿Quedó, según la entrega que devuelve el servidor? `null`: ya no es suya. Si no, por qué. */
function whyNotDone(attempt: CourierAttempt, order: DriverCourierOrderView | null): string | null {
  const sameTrip = order?.acceptedAt === attempt.acceptedAt
  if (attempt.step === 'release') return order && sameTrip ? (attempt.detail ?? NOT_SAVED) : null
  if (!order || !sameTrip) return 'No encontramos esa entrega.'
  // El cobro y su paso entran juntos (`driver_courier_step`): cobrada es registrada, aunque después se cancelara.
  const done = attempt.charge
    ? order.transportCollected
    : attempt.step === 'fail'
      ? order.status === 'cancelled'
      : order.status !== 'cancelled' &&
        (attempt.step === 'deliver' ? order.status === 'delivered' : rank(order) >= PICKED)
  if (done) return null
  if (order.status === 'cancelled') return 'Esta entrega ya no está disponible'
  return attempt.detail ?? NOT_SAVED
}

/** ¿Vale la pena preguntar por este? Lo que el servidor negó ya se sabe. */
function isOpen(a: CourierAttempt): boolean {
  if (sending.has(a.key)) return false
  return a.state !== 'failed' || (!a.final && Math.abs(Date.now() - a.at) < LATE_MS)
}

export function hasOpenCourierAttempts(): boolean {
  return mine().some(isOpen)
}

let running: Promise<void> | null = null
let again = false

/** Pregunta cómo están las entregas de las que falta saber algo. No envía nada. */
export function reconcileCourierAttempts(): Promise<void> {
  if (running) {
    again = true
    return running
  }
  running = ask().finally(() => {
    running = null
    if (!again) return
    again = false
    void reconcileCourierAttempts()
  })
  return running
}

async function ask(): Promise<void> {
  const touch = captureTouch()
  for (const { key } of mine().filter(isOpen)) {
    const attempt = mine().find((a) => a.key === key)
    if (!attempt || !isOpen(attempt)) continue
    let detail: DriverCourierDetail | null = null
    try {
      const signer = await signerInTime(touch)
      if (signer === 'stale') return
      const res = await apiWithToken(signer?.token ?? null).get<{ data: DriverCourierDetail }>(
        `/driver/courier-orders/${attempt.orderId}`,
      )
      detail = res.data
    } catch (err) {
      if (sessionEpoch() !== touch.epoch) return
      if (!(err instanceof ApiError) || err.status !== 404) continue
    }
    if (sessionEpoch() !== touch.epoch) return
    const order = detail?.mine ? detail.order : null
    if (order) seen.set(attempt.orderId, order)
    // Mientras se preguntaba, otra pestaña lo resolvió, o se tocó otra vez.
    const now = mine().find((a) => a.key === key)
    if (!now) {
      notify()
      continue
    }
    const why = whyNotDone(now, order)
    // `done`: el servidor ya dijo que sí; solo faltaba leerla.
    if (why == null || now.state === 'done') drop(key)
    // Otra pestaña lo está enviando, o se recargó a medio envío: aún puede entrar.
    else if (now.state === 'sent' && !isDirectInFlight(now.orderId)) {
      put({ ...now, state: 'failed', detail: why, hidden: undefined })
    }
    notify()
  }
  // Lo que viajaba en una pestaña que ya no está deja de contar con el tiempo.
  notify()
}

// ── Lo que se pinta ─────────────────────────────────────────────────────────

/** Una entrega y si falta saber con qué se cobró: el servidor dijo que sí, pero no se ha releído. */
export type CourierView = DriverCourierOrderView & { methodUnread?: true }

/** Cómo queda una entrega con un paso ya registrado, antes de releerla. NUNCA el método que se envió (CAX-DE-002). */
export function afterCourierStep(
  order: CourierView,
  step: 'pick_up' | 'deliver',
  charge: boolean,
): CourierView {
  const status = step === 'deliver' ? 'delivered' : 'picked_up'
  return {
    ...order,
    status: rank(order) < rank({ status }) ? status : order.status,
    deliveredAt:
      step === 'deliver' ? (order.deliveredAt ?? new Date().toISOString()) : order.deliveredAt,
    ...(charge && !order.transportCollected
      ? { transportCollected: true, paymentMethod: null, methodUnread: true as const }
      : {}),
  }
}

/**
 * La entrega que trajo la pantalla, con lo que ya se sabe de ella: una lectura vieja, o que falla, no vuelve a ofrecer un
 * cobro que quedó. Dentro del mismo viaje solo avanza.
 */
export function courierView(
  order: CourierView,
  attempt: CourierAttempt | null,
  known: DriverCourierOrderView | null,
): CourierView {
  if (known && known.acceptedAt === order.acceptedAt) {
    const more =
      rank(known) > rank(order) ||
      (known.transportCollected && (!order.transportCollected || order.methodUnread))
    if (more && rank(known) >= rank(order)) return known
  }
  if (
    attempt?.state === 'done' &&
    attempt.acceptedAt === order.acceptedAt &&
    (attempt.step === 'pick_up' || attempt.step === 'deliver')
  ) {
    return afterCourierStep(order, attempt.step, attempt.charge)
  }
  return order
}

/** Marca que la pantalla de esa entrega ya dice lo que pasa. Devuelve la baja. */
export function attendCourier(orderId: string): () => void {
  attended.set(orderId, (attended.get(orderId) ?? 0) + 1)
  notify()
  return () => {
    const left = (attended.get(orderId) ?? 1) - 1
    if (left > 0) attended.set(orderId, left)
    else attended.delete(orderId)
    notify()
  }
}

/** Lo que hay que avisar: lo que falló o no se sabe, y nadie tiene delante. */
export function courierNotices(): (CourierAttempt & { persisted: boolean })[] {
  return mine()
    .filter(
      (a) =>
        a.state !== 'done' &&
        !a.hidden &&
        !attended.has(a.orderId) &&
        !(a.state === 'sent' && isDirectInFlight(a.orderId)),
    )
    .map((a) => ({ ...a, persisted: !memory.has(a.key) }))
}

/** Cierra el aviso. Si aún no se sabe qué pasó, el apunte se queda: sigue frenando el cobro. */
export function dismissCourierNotice(key: string): void {
  const attempt = mine().find((a) => a.key === key)
  if (attempt?.state === 'sent') put({ ...attempt, hidden: true })
  else drop(key)
  notify()
}

export function resetCourierAttemptsForTests(): void {
  memory.clear()
  sending.clear()
  seen.clear()
  attended.clear()
  running = null
  again = false
}
