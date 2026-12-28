'use client'

import { ApiError, DEFAULT_TIMEOUT_MS } from '@tindivo/api-client'
import {
  COURIER_STATUSES,
  type DriverCourierDetail,
  type DriverCourierOrderView,
  type DriverCourierStepRequest,
} from '@tindivo/contracts'
import { apiWithToken } from './api'
import { createEntryStore } from './entry-store'
import { sessionEpoch, sessionOwner, subscribeSessionScope } from './session-scope'
import { captureTouch, isUndecided, signerForTouch, type Touch } from './transitions'

/**
 * LO QUE SE TOCÓ EN UNA ENTREGA, FUERA DE LA PANTALLA (CAX-DE-001).
 *
 * El resultado de un paso vivía en la ficha que lo envió: si el motorizado cobraba y salía antes de la respuesta, el fallo
 * no se veía en ningún sitio y al volver se ofrecía cobrar otra vez. Aquí se apunta ANTES de enviar, a nombre de quien
 * tocó, y se queda hasta saber qué pasó. Usa las piezas de la comida: una clave por apunte (`entry-store.ts`) y el aviso
 * que no se va solo (`discarded-deliveries-notice.tsx`).
 *
 * NO ES UNA COLA, a diferencia de la comida: NUNCA REENVÍA. Los pasos de Entregas no llevan clave de idempotencia, y un
 * cobro repetido lo decide la persona. Solo se le PREGUNTA al servidor cómo está la entrega (`reconcileCourierAttempts`).
 * Mientras no se sepa, ninguna pantalla vuelve a ofrecer ese cobro.
 *
 * EL COBRO SE APUNTA APARTE de los demás pasos: ninguno de ellos lo borra. Un cobro registrado se queda hasta que una
 * lectura lo devuelve cobrado; un «no» no lo quita. Solo lo del cobro frena la pantalla: los demás pasos se apuntan para
 * avisar si fallan sin que nadie lo vea.
 *
 * SI SE RECARGA O SE CIERRA LA APP CON EL ENVÍO EN CURSO, el apunte sigue en el teléfono y al abrirla se pregunta. Como el
 * envío pudo salir justo antes, un «no está cobrada» no cuenta hasta 45 s después de abrirla. Los plazos se miden con el
 * reloj que no se puede cambiar (`performance.now`): la hora del teléfono no los acorta.
 *
 * LO QUE NO SE PUEDE EVITAR DESDE EL TELÉFONO:
 * - Tras un «no está cobrada» el envío aún puede entrar. Se pregunta durante 5 minutos desde el toque, o desde que se abre
 *   la app; después se nota solo si alguna pantalla lee la entrega. Hasta entonces el aviso dice que no se registró.
 * - Si el servidor no contesta, el cobro sigue en duda, sin plazo: no se ofrece otra vez a ciegas.
 * - Con el almacenamiento lleno o bloqueado, el apunte vale solo en su pestaña y se pierde al recargar o cerrar (el aviso
 *   lo dice): la app abierta de nuevo ofrece el cobro si el servidor no lo tiene.
 * - Otra pestaña con el tablero viejo puede ofrecer hasta 15 s un cobro que esta ya leyó. Repetirlo no cambia nada en el
 *   servidor.
 * - Con el teléfono suspendido ese reloj puede pararse: los 45 s y los 5 minutos pueden durar más en hora real.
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
   * - `lost`: ya no es suya, y no se sabe si quedó.
   */
  state: 'sent' | 'done' | 'failed' | 'lost'
  detail?: string
  /** El envío terminó, sin que se sepa si quedó. Si falta, puede seguir en camino. */
  ended?: true
  /** Lo negó el servidor, o no llegó a salir: ya no puede entrar tarde. */
  final?: true
  /** Cerró el aviso sin que aún se supiera. Sigue frenando el cobro. */
  hidden?: true
}

const NOT_SAVED = 'No se pudo guardar. Intenta de nuevo.'
/** Un envío dado por fallido puede entrar tarde: se sigue preguntando este rato. */
const LATE_MS = 5 * 60_000
/** Más que leer la sesión y el envío, 15 s cada uno. Pasado esto, la pestaña que enviaba ya no está. */
const IN_FLIGHT_MS = 45_000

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
/** Desde cuándo conoce esta pestaña cada apunte: el toque o, si venía de antes, al abrirla (`performance.now`). */
const knownSince = new Map<string, number>()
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
  knownSince.delete(key)
  store.drop(key)
}

/** Los de la cuenta con sesión; sin sesión, ninguno. */
function mine(): CourierAttempt[] {
  const owner = sessionOwner()
  if (owner == null) return []
  const all = new Map([...store.all(), ...memory.values()].map((a) => [a.key, a]))
  return [...all.values()].filter((a) => a.ownerId === owner)
}

/** El cobro de esa entrega: el registrado o, si no hay, el último que se tocó. */
export function courierCharge(orderId: string): CourierAttempt | null {
  const all = mine().filter((a) => a.charge && a.orderId === orderId)
  return all.find((a) => a.state === 'done') ?? all.at(-1) ?? null
}

/** El último paso sin cobro de esa entrega. */
export function courierStep(orderId: string): CourierAttempt | null {
  return mine().findLast((a) => !a.charge && a.orderId === orderId) ?? null
}

/** Hace cuánto conoce esta pestaña ese apunte. */
function age(key: string): number {
  const now = performance.now()
  if (!knownSince.has(key)) knownSince.set(key, now)
  return now - (knownSince.get(key) ?? now)
}

/** ¿Puede seguir en camino, desde esta pestaña, desde otra o desde antes de recargar? */
function isTravelling(a: CourierAttempt): boolean {
  return a.state === 'sent' && !a.ended && age(a.key) < IN_FLIGHT_MS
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

/** Apunta el paso antes de enviarlo. Sustituye al anterior de esa entrega: el cobro al cobro, y los demás entre sí. */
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
  /** El mismo paso ya se había enviado y aún puede entrar: aunque este no quede, hay que seguir preguntando. */
  let mayLand = false
  const replace = (owner: string) => {
    for (const old of [...store.all(), ...memory.values()]) {
      if (old.orderId !== order.id || old.ownerId !== owner || old.key === key) continue
      if (old.charge !== current.charge) continue
      const sameTrip = old.acceptedAt === order.acceptedAt
      // Registrado y sin releer: no lo borra nada más que una lectura.
      if (old.state === 'done' && sameTrip) continue
      if (sameTrip && old.step === request.step && !old.final) mayLand = true
      drop(old.key)
    }
  }
  const save = (patch: Partial<CourierAttempt>) => {
    current = { ...current, ...patch }
    // Sin dueño no se le puede enseñar a nadie: lo dice solo la pantalla.
    if (current.ownerId) put(current as CourierAttempt)
    notify()
  }
  /** Los pasos sin cobro que ya estaban al tocar este. Así se sabe cuáles son de antes sin mirar la hora. */
  const earlier = new Set(
    [...store.all(), ...memory.values()]
      .filter((a) => a.orderId === order.id && !a.charge)
      .map((a) => a.key),
  )
  if (ownerId) replace(ownerId)
  sending.add(key)
  knownSince.set(key, performance.now())
  save({})

  return {
    owned: (id) => {
      if (current.ownerId) return
      replace(id)
      save({ ownerId: id })
    },
    ok: () => {
      sending.delete(key)
      // Siguió con la entrega: el fallo de un paso sin cobro anterior ya no dice nada.
      for (const old of [...store.all(), ...memory.values()]) {
        if (earlier.has(old.key) && old.ownerId === current.ownerId) drop(old.key)
      }
      if (!current.charge) {
        drop(key)
        return notify()
      }
      save({ state: 'done' })
      void reconcileCourierAttempts()
    },
    failed: (err, sent) => {
      sending.delete(key)
      const detail = err instanceof ApiError ? (err.problem.detail ?? err.message) : NOT_SAVED
      if (!sent || (err instanceof ApiError && !isUndecided(err))) {
        return save({ state: 'failed', final: mayLand ? undefined : true, detail })
      }
      save({ state: 'sent', ended: true, detail })
      void reconcileCourierAttempts()
    },
  }
}

/** La pantalla que lo envió sigue ahí y ya dijo el fallo. Lo del cobro se queda: hay que recordarlo al volver a cobrar. */
export function courierFailureTold(orderId: string): void {
  const attempt = courierStep(orderId)
  if (!attempt) return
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

/** ¿Quedó, según la entrega que devuelve el servidor, o ya da igual? `null`: ya no es suya. */
function verdict(
  attempt: CourierAttempt,
  order: DriverCourierOrderView | null,
): 'done' | 'lost' | { why: string } {
  const sameTrip = order?.acceptedAt === attempt.acceptedAt
  if (attempt.step === 'release') {
    // Recogida o cobrada ya no se puede soltar: decirlo no sirve.
    const releasable = order && sameTrip && rank(order) < PICKED && !order.transportCollected
    return releasable ? { why: attempt.detail ?? NOT_SAVED } : 'done'
  }
  if (!order || !sameTrip) return 'lost'
  // El cobro y su paso entran juntos (`driver_courier_step`): cobrada es registrada, aunque después se cancelara.
  const done = attempt.charge
    ? order.transportCollected
    : attempt.step === 'fail'
      ? order.status === 'cancelled' || order.status === 'delivered'
      : order.status !== 'cancelled' &&
        (attempt.step === 'deliver' ? order.status === 'delivered' : rank(order) >= PICKED)
  if (done) return 'done'
  if (order.status === 'cancelled') return { why: 'Esta entrega ya no está disponible' }
  return { why: attempt.detail ?? NOT_SAVED }
}

/** Guarda lo leído. Dentro del mismo viaje solo avanza: una respuesta que llega tarde no deshace lo que ya se supo. */
function remember(order: DriverCourierOrderView): void {
  const prev = seen.get(order.id)
  const older =
    prev?.acceptedAt === order.acceptedAt &&
    (rank(prev) > rank(order) || (prev.transportCollected && !order.transportCollected))
  if (!older) seen.set(order.id, order)
}

/**
 * Una pantalla leyó entregas suyas. Lo que diga que quedó, quedó, y su aviso se va; lo que diga que no, no cuenta: pudo
 * pedirse antes de que entrara. `epoch`, la de cuando se pidió.
 */
export function courierRead(orders: DriverCourierOrderView[], epoch: number): void {
  if (epoch !== sessionEpoch()) return
  const attempts = mine()
  for (const order of orders) {
    const own = attempts.filter((a) => a.orderId === order.id)
    if (own.length === 0) continue
    remember(order)
    for (const a of own) if (verdict(a, order) === 'done') drop(a.key)
  }
  notify()
}

/** ¿Vale la pena preguntar por este? Lo que el servidor negó ya se sabe. */
function isOpen(a: CourierAttempt): boolean {
  if (sending.has(a.key)) return false
  if (a.state === 'sent' || a.state === 'done') return true
  return !a.final && age(a.key) < LATE_MS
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
    // Una lectura solo puede negar lo que ya había terminado al pedirla.
    const travelling = isTravelling(attempt)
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
    // Vale también para los demás apuntes de esa entrega.
    if (order) courierRead([order], touch.epoch)
    // Mientras se preguntaba, otra pestaña lo resolvió, o se tocó otra vez.
    const now = mine().find((a) => a.key === key)
    if (!now) {
      notify()
      continue
    }
    const result = verdict(now, order)
    // Un `done` ya no es suyo: no queda nada que releer.
    const nothingLeft = result === 'lost' && attempt.state === 'done'
    if (result === 'done' || nothingLeft) drop(key)
    else if (now.state === 'sent' && now.ended === attempt.ended && !travelling) {
      const next =
        result === 'lost'
          ? { state: 'lost' as const }
          : { state: 'failed' as const, detail: result.why }
      put({ ...now, ...next, hidden: undefined })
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
  charge: CourierAttempt | null,
  known: DriverCourierOrderView | null,
): CourierView {
  let view = order
  if (known && known.acceptedAt === order.acceptedAt) {
    if (rank(known) > rank(order)) view = known
    if (known.transportCollected && (!view.transportCollected || view.methodUnread)) {
      const { methodUnread: _unread, ...rest } = view
      view = { ...rest, transportCollected: true, paymentMethod: known.paymentMethod }
    }
  }
  if (
    charge?.state === 'done' &&
    charge.acceptedAt === order.acceptedAt &&
    (charge.step === 'pick_up' || charge.step === 'deliver')
  ) {
    return afterCourierStep(view, charge.step, true)
  }
  return view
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
        !isTravelling(a) &&
        // Otro intento de un cobro que ya se sabe que quedó.
        !(a.charge && courierCharge(a.orderId)?.state === 'done'),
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
  knownSince.clear()
  seen.clear()
  attended.clear()
  running = null
  again = false
}
