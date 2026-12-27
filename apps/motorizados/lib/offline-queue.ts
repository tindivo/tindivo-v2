'use client'

/**
 * Cola offline "lite" (sin service worker sync): las transiciones que fallan
 * por RED se encolan en localStorage y se reintentan en orden al volver la
 * conexión. El estado optimista por pedido permite que la UI avance.
 *
 * La comparten todas las pestañas: cada transición va en su propia clave
 * (`entry-store.ts`) y solo una pestaña la vacía a la vez (`flush-turn.ts`).
 *
 * Cada item es de quien lo encoló (`ownerId`): `flushQueue` solo reenvía los del
 * dueño de la sesión, y el contador solo cuenta esos.
 *
 * Los que dejó la versión anterior no traen `ownerId` (D-006): no se reenvían bajo
 * ninguna cuenta hasta que el servidor confirma de quién son (`transitions.ts`,
 * `adoptLegacy`), y mientras tanto se avisa sin dar datos del pedido.
 */

import { isActionInFlight, lastDirectPlace } from './direct-actions'
import { createEntryStore } from './entry-store'
import { NEXT_STATUS, statusRank } from './reconcile'
import { sessionOwner } from './session-scope'

export interface QueuedTransition {
  /** Idempotency-Key: el reintento reusa la misma para no duplicar. */
  key: string
  orderId: string
  action: string
  params: Record<string, unknown>
  /** Su sitio en la cola (`takePlace`). Solo ordena. */
  ts: number
  /** La hora del teléfono al tocar. Los items viejos no la traen. */
  touchedAt?: number
  /** Número visible del pedido, para el aviso si el servidor lo niega. Opcional: los items viejos no lo traen. */
  shortId?: string
  /**
   * El `user.id` de quien la encoló: de él es el aviso si el servidor la niega. No lo traen los items viejos, ni una
   * entrega tocada antes de saber de quién es la sesión: a los dos se lo pone el servidor (`adoptLegacy`).
   */
  ownerId?: string
  /** Cuántas veces el servidor contestó con un fallo pasajero (5xx, 401, 429…) al reenviarla. */
  fails?: number
  /** Ya se avisó de que sigue sin confirmarse. */
  noticed?: true
  /** Heredado de la versión anterior y adoptado tras confirmarlo el servidor (D-006): avisa hasta reenviarse. */
  legacy?: true
}

const store = createEntryStore<QueuedTransition>({
  prefix: 'tindivo.drv.outbox.v2:',
  v1Key: 'tindivo.drv.outbox.v1',
  time: (item) => item.ts,
})

const queueListeners = new Set<() => void>()

function notify(): void {
  for (const l of queueListeners) l()
}

/** Avisa de cada cambio de la cola, también desde otra pestaña: el aviso de lo heredado se repinta al resolverse. */
export function subscribeQueue(listener: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (store.owns(e.key)) listener()
  }
  queueListeners.add(listener)
  window.addEventListener('storage', onStorage)
  return () => {
    queueListeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** El último sitio dado en esta pestaña. Lo que tocó otra y aún viaja, o ya se hizo, está en `direct-actions.ts`. */
let lastPlace = 0

/**
 * El sitio en la cola de lo que se acaba de tocar (`ts`): detrás de todo lo tocado antes, aunque el reloj del teléfono
 * se haya atrasado. SE PIDE AL TOCAR, no al guardar: una petición colgada se guarda más tarde que lo que se tocó después
 * de ella, y la entrega no puede salir antes que su recojo.
 */
export function takePlace(): number {
  lastPlace = Math.max(
    Date.now(),
    lastPlace + 1,
    lastDirectPlace() + 1,
    ...peekAll().map((i) => i.ts + 1),
  )
  return lastPlace
}

/** Devuelve si quedó guardada. Con `false` no se va a reenviar nunca: quien llama no puede decir que está hecha. */
export function enqueue(item: QueuedTransition): boolean {
  const saved = store.put(item)
  notify()
  return saved
}

/**
 * Lo que esta pestaña guardó ANTES de enviarlo: toda entrega o «no apareció» (K2, CAX-D-004). Mientras lo lleve ella, la
 * cola no lo envía ni lo pinta como hecho. Solo en memoria: si la app se cierra o se recarga, es un guardado más. Por lo
 * mismo, las DEMÁS pestañas sí lo pintan como pendiente mientras espera o viaja.
 *
 * La copia se retira cuando el servidor decide: la registra, o la niega (y entonces queda el aviso). Un 500, un 401 o la
 * falta de red no deciden nada: se queda, y la envía la cola.
 */
const held = new Set<string>()

/** Guarda la acción y se la reserva a esta pestaña. Con `false` no cupo: solo vive en este envío. */
export function hold(item: QueuedTransition): boolean {
  held.add(item.key)
  if (enqueue(item)) return true
  held.delete(item.key)
  return false
}

export function isHeld(key: string): boolean {
  return held.has(key)
}

/** Esta pestaña ya no la lleva: lo que siga guardado es de la cola. */
export function unhold(key: string): void {
  held.delete(key)
  // Aunque no la llevara: ya no viaja (`isClosing`).
  notify()
}

/** Cambia un elemento que se queda en la cola (los fallos del servidor, si ya se avisó). */
export function updateQueued(
  key: string,
  patch: Pick<QueuedTransition, 'fails' | 'noticed'>,
): void {
  const item = peekAll().find((i) => i.key === key)
  if (!item) return
  store.put({ ...item, ...patch })
  notify()
}

export function peekAll(): QueuedTransition[] {
  return store.all()
}

export function remove(key: string) {
  store.drop(key)
  notify()
}

/**
 * Acciones que cierran el pedido: si no quedan registradas, el motorizado cree que terminó y el pedido sigue abierto.
 * Nunca se pierden en silencio (D-004).
 */
export const CLOSES_ORDER: ReadonlySet<string> = new Set(['deliver', 'no_show'])

/**
 * ¿Hay una entrega o un «no apareció» de este pedido viajando o pendiente de confirmar? Mientras tanto ninguna pantalla
 * ofrece cobrar ni cerrar otra vez: el dinero ya está cobrado, y la segunda podría salir con otro pago.
 *
 * Una sin dueño cuenta hasta que el servidor diga que no es de esta cuenta.
 */
export function isClosing(orderId: string): boolean {
  if ([...CLOSES_ORDER].some((action) => isActionInFlight(orderId, action))) return true
  const owner = sessionOwner()
  return peekAll().some(
    (i) =>
      i.orderId === orderId &&
      CLOSES_ORDER.has(i.action) &&
      (i.ownerId == null
        ? owner == null || !checked.has(checkedKey(owner, i.key))
        : i.ownerId === owner),
  )
}

/** Lo que encoló la versión anterior: sin dueño. */
export function legacyQueued(): QueuedTransition[] {
  return peekAll().filter((i) => i.ownerId == null)
}

/**
 * Heredados por los que ya se le preguntó al servidor con esta cuenta y se quedan como están: o no son suyos (404 o
 * vista previa), o son suyos con una acción que no se sabe reconciliar. Se conservan intactos, sin reenviarse ni
 * avisar a esa cuenta. Solo en memoria de la pestaña: al recargar se vuelve a preguntar.
 */
const checked = new Set<string>()
const checkedKey = (ownerId: string, key: string) => `${ownerId}\u0000${key}`

export function markLegacyChecked(ownerId: string, key: string): void {
  checked.add(checkedKey(ownerId, key))
  notify()
}

/** Los heredados por los que aún hay que preguntarle al servidor con esta cuenta. */
export function legacyToCheck(ownerId: string): QueuedTransition[] {
  return legacyQueued().filter((i) => !checked.has(checkedKey(ownerId, i.key)))
}

/**
 * ¿Toca avisar a esta cuenta de algo heredado (D-006)? Solo mientras falte preguntarle al servidor por alguno, o haya
 * uno suyo ya adoptado que aún no salió. Lo que el servidor dijo que no es suyo no le avisa, ni lo que esta pestaña está
 * enviando ahora.
 */
export function legacyNeedsNotice(ownerId: string): boolean {
  return peekAll().some(
    (i) =>
      !held.has(i.key) &&
      ((i.ownerId == null && !checked.has(checkedKey(ownerId, i.key))) ||
        (i.ownerId === ownerId && i.legacy === true)),
  )
}

/**
 * Le pone dueño a un heredado que el servidor confirmó como suyo: desde aquí cuenta como pendiente y sale por el
 * camino normal, con su clave original, y se pinta en el tablero como cualquier transición encolada. Toma el número del
 * pedido si no lo traía, para nombrarlo en el aviso si el servidor lo niega (es suyo: ya no es un dato ajeno).
 */
export function adoptLegacy(key: string, ownerId: string, shortId?: string): void {
  const item = peekAll().find((i) => i.key === key && i.ownerId == null)
  if (!item) return
  store.put({
    ...item,
    ownerId,
    legacy: true,
    ...(!item.shortId && shortId ? { shortId } : {}),
  })
  notify()
}

/** ¿Hay algo que vaciar con esta sesión? Lo suyo, o un heredado por el que aún no se preguntó. */
export function hasQueuedWork(): boolean {
  const owner = sessionOwner()
  if (owner == null) return false
  return peekAll().some(
    (i) => i.ownerId === owner || (i.ownerId == null && !checked.has(checkedKey(owner, i.key))),
  )
}

export function resetLegacyChecksForTests(): void {
  checked.clear()
}

/** Lo que esta sesión tiene pendiente de enviar: lo de otra cuenta no se cuenta (ni se le enseña). */
export function queueSize(): number {
  const owner = sessionOwner()
  if (owner == null) return 0
  return peekAll().filter((i) => i.ownerId === owner && !held.has(i.key)).length
}

/**
 * Los estados optimistas que se pintan encima del servidor: el de la última transición pendiente de cada pedido, solo
 * del dueño de la sesión. Lo que encoló A no pinta el board de B, y vuelve a aplicarse cuando A entra.
 *
 * SALE DE LA COLA, no se guarda aparte: guardado aparte, dos pestañas se lo pisaban, y uno sin transición detrás dejaba
 * el pedido invisible en las tres listas del board, sin que nadie lo pudiera tomar.
 */
export function getOptimistic(): Record<string, string> {
  const owner = sessionOwner()
  if (owner == null) return {}
  const map: Record<string, string> = {}
  for (const item of peekAll()) {
    const next = NEXT_STATUS[item.action]
    if (item.ownerId === owner && next && !held.has(item.key)) map[item.orderId] = next
  }
  return map
}

/**
 * El estado que se pinta. El optimista nunca hace retroceder el pedido: si el servidor ya va por delante (la primera
 * petición llegó y se perdió la respuesta), un «recogido» pendiente volvería a pedir que se cobre lo ya entregado. Y lo
 * que el servidor ya cerró, entregado o cancelado, está cerrado.
 */
export function paintedStatus(real: string, optimistic: string | undefined): string {
  if (!optimistic || real === 'delivered' || real === 'cancelled') return real
  // «Cancelado» no tiene rango: es de un «no apareció» pendiente y va por delante de cualquier estado abierto.
  return statusRank(real) >= (statusRank(optimistic) || Number.POSITIVE_INFINITY)
    ? real
    : optimistic
}
