'use client'

/**
 * Cola offline "lite" (sin service worker sync): las transiciones que fallan
 * por RED se encolan en localStorage y se reintentan en orden al volver la
 * conexión. El estado optimista por pedido permite que la UI avance.
 *
 * Cada item es de quien lo encoló (`ownerId`): `flushQueue` solo reenvía los del
 * dueño de la sesión, y el contador solo cuenta esos.
 *
 * Los que dejó la versión anterior no traen `ownerId` (D-006): no se reenvían bajo
 * ninguna cuenta hasta que el servidor confirma de quién son (`transitions.ts`,
 * `adoptLegacy`), y mientras tanto se avisa sin dar datos del pedido.
 */

import { sessionOwner } from './session-scope'

export interface QueuedTransition {
  /** Idempotency-Key: el reintento reusa la misma para no duplicar. */
  key: string
  orderId: string
  action: string
  params: Record<string, unknown>
  ts: number
  /** Número visible del pedido, para el aviso si el servidor lo niega. Opcional: los items viejos no lo traen. */
  shortId?: string
  /** El `user.id` de quien la encoló: de él es el aviso si el servidor la niega. Los items viejos no lo traen. */
  ownerId?: string
}

const OUTBOX_KEY = 'tindivo.drv.outbox.v1'
/**
 * v2: por dueño y pedido (`{ [ownerId]: { [orderId]: status } }`). En la v1 iba
 * solo por pedido: en un pedido reasignado que tenían encolado A y B, el último
 * en escribir pisaba al otro y A veía el estado de B. La v1 no se lee: sus
 * optimistas no tienen dueño, y uno sin dueño nunca se aplica.
 */
const OPTIMISTIC_KEY = 'tindivo.drv.optimistic.v2'
type OptimisticMap = Record<string, Record<string, string>>

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // localStorage lleno o bloqueado: la cola degrada a memoria de la sesión.
  }
}

const queueListeners = new Set<() => void>()

function writeQueue(list: QueuedTransition[]) {
  write(OUTBOX_KEY, list)
  for (const l of queueListeners) l()
}

/** Avisa de cada cambio de la cola: el aviso de lo heredado se repinta al resolverse. */
export function subscribeQueue(listener: () => void): () => void {
  queueListeners.add(listener)
  return () => {
    queueListeners.delete(listener)
  }
}

export function enqueue(item: QueuedTransition) {
  const list = read<QueuedTransition[]>(OUTBOX_KEY, [])
  list.push(item)
  writeQueue(list)
}

export function peekAll(): QueuedTransition[] {
  return read<QueuedTransition[]>(OUTBOX_KEY, [])
}

export function remove(key: string) {
  writeQueue(peekAll().filter((i) => i.key !== key))
}

/** Lo que encoló la versión anterior: sin dueño. */
export function legacyQueued(): QueuedTransition[] {
  return peekAll().filter((i) => i.ownerId == null)
}

/**
 * Heredados por los que el servidor ya contestó que no son de esta cuenta (404 o vista previa). Solo en memoria de la
 * pestaña: no se le vuelve a preguntar en cada sondeo, y al recargar se pregunta otra vez.
 */
const notMine = new Set<string>()
const notMineKey = (ownerId: string, key: string) => `${ownerId}\u0000${key}`

export function markLegacyNotMine(ownerId: string, key: string): void {
  notMine.add(notMineKey(ownerId, key))
}

/** Los heredados por los que aún hay que preguntarle al servidor con esta cuenta. */
export function legacyToCheck(ownerId: string): QueuedTransition[] {
  return legacyQueued().filter((i) => !notMine.has(notMineKey(ownerId, i.key)))
}

/**
 * Le pone dueño a un heredado que el servidor confirmó como suyo: desde aquí cuenta como pendiente y sale por el
 * camino normal, con su clave original. Toma el número del pedido si no lo traía, para nombrarlo en el aviso si el
 * servidor lo niega (es suyo: ya no es un dato ajeno).
 */
export function adoptLegacy(key: string, ownerId: string, shortId?: string): void {
  let changed = false
  const list = peekAll().map((i) => {
    if (i.key !== key || i.ownerId != null) return i
    changed = true
    return { ...i, ownerId, ...(!i.shortId && shortId ? { shortId } : {}) }
  })
  if (changed) writeQueue(list)
}

/** ¿Hay algo que vaciar con esta sesión? Lo suyo, o un heredado por el que aún no se preguntó. */
export function hasQueuedWork(): boolean {
  const owner = sessionOwner()
  if (owner == null) return false
  return peekAll().some(
    (i) => i.ownerId === owner || (i.ownerId == null && !notMine.has(notMineKey(owner, i.key))),
  )
}

export function resetLegacyChecksForTests(): void {
  notMine.clear()
}

/** Lo que esta sesión tiene pendiente de enviar: lo de otra cuenta no se cuenta (ni se le enseña). */
export function queueSize(): number {
  const owner = sessionOwner()
  if (owner == null) return 0
  return peekAll().filter((i) => i.ownerId === owner).length
}

export function setOptimistic(orderId: string, status: string, ownerId: string) {
  const map = read<OptimisticMap>(OPTIMISTIC_KEY, {})
  map[ownerId] = { ...(map[ownerId] ?? {}), [orderId]: status }
  write(OPTIMISTIC_KEY, map)
}

export function clearOptimistic(orderId: string, ownerId: string) {
  const map = read<OptimisticMap>(OPTIMISTIC_KEY, {})
  const mine = map[ownerId]
  if (!mine || !(orderId in mine)) return
  delete mine[orderId]
  if (Object.keys(mine).length === 0) delete map[ownerId]
  write(OPTIMISTIC_KEY, map)
}

/**
 * Los estados optimistas QUE SE APLICAN: solo los de pedidos con una transición
 * pendiente del dueño de la sesión. Lo que encoló A no pinta el board de B (ni
 * nada sin sesión); se guarda y vuelve a aplicarse cuando A entra.
 */
export function getOptimistic(): Record<string, string> {
  const owner = sessionOwner()
  if (owner == null) return {}
  const mine = new Set(peekAll().flatMap((i) => (i.ownerId === owner ? [i.orderId] : [])))
  const own = read<OptimisticMap>(OPTIMISTIC_KEY, {})[owner] ?? {}
  return Object.fromEntries(Object.entries(own).filter(([orderId]) => mine.has(orderId)))
}

/**
 * Borra los estados optimistas que ya no tienen transición encolada detrás.
 *
 * Un optimista huérfano no es cosmético: en el board pisa al estado real, así
 * que el pedido deja de ser `waiting_driver` y sale de "disponibles"; y como en
 * la base sigue sin motorizado, tampoco entra en "mis pedidos". Desaparece de
 * las tres listas y nadie lo puede tomar, con la comida enfriándose.
 *
 * Un item sin dueño (versión anterior) no cuenta como transición detrás: no se
 * envía hasta que el servidor confirma de quién es (ver `flushQueue`), y su
 * optimista podría ser de otra cuenta.
 *
 * El de OTRA cuenta sí se conserva (no se aplica: ver `getOptimistic`). Borrarlo
 * con B dentro, o al arrancar antes de saber el dueño, haría que A volviera a ver
 * su entrega pendiente como no hecha mientras la cola aún va a enviarla, y la
 * repitiera.
 *
 * Devuelve cuántos limpió.
 */
export function reconcileOptimistic(): number {
  const map = read<OptimisticMap>(OPTIMISTIC_KEY, {})
  // Cada optimista lo respalda una transición pendiente DEL MISMO dueño y pedido.
  const pending = new Set(
    peekAll().flatMap((i) => (i.ownerId ? [`${i.ownerId}\u0000${i.orderId}`] : [])),
  )
  let cleaned = 0
  for (const [ownerId, orders] of Object.entries(map)) {
    for (const orderId of Object.keys(orders)) {
      if (!pending.has(`${ownerId}\u0000${orderId}`)) {
        delete orders[orderId]
        cleaned++
      }
    }
    if (Object.keys(orders).length === 0) delete map[ownerId]
  }
  if (cleaned > 0) write(OPTIMISTIC_KEY, map)
  return cleaned
}
