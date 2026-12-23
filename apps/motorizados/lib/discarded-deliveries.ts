'use client'

import { peekAll } from './offline-queue'
import { sessionOwner, subscribeSessionScope } from './session-scope'

/**
 * Entregas que se encolaron sin señal y que el servidor NEGÓ al reconectar.
 *
 * La cola offline (`transitions.ts`) descarta el item ante un 4xx/5xx, y está bien que no lo reintente: el servidor
 * ya dio su veredicto. Lo que no puede pasar es que se pierda en silencio. El caso que lo destapó: el motorizado
 * entrega sin señal con la hoja vieja y registra efectivo; mientras, el negocio confirma el Yape; al volver la señal
 * la 0303 niega la entrega (`payment_already_confirmed`) y el pedido vuelve a «recogido» sin que nadie se lo diga.
 *
 * Por eso se guardan aquí, en `localStorage` (sobreviven a una recarga y a cerrar la app), con el texto que mandó el
 * servidor, hasta que el motorizado cierra el aviso. Solo `deliver` y `no_show`: son las acciones que cierran
 * el pedido, y su rechazo deja al motorizado creyendo que terminó.
 *
 * DOS GARANTÍAS MÁS (R1 de la versión final, lote D):
 *
 * - D-004: el aviso entra PRIMERO en memoria, y solo después se intenta guardar. Si `localStorage` falla (lleno,
 *   bloqueado), el aviso sigue a la vista toda la sesión y dice que no sobrevivirá a cerrar la app.
 * - D-005: el aviso es del motorizado que encoló la entrega (`ownerId`). Solo lo ve esa cuenta: quien entra después
 *   en el mismo teléfono no ve el número ni el detalle de la anterior. Los guardados por una versión anterior, sin
 *   dueño, no se le enseñan a nadie.
 */

export interface DiscardedDelivery {
  /** La Idempotency-Key del intento: identifica el aviso (un pedido podría tener más de uno). */
  key: string
  orderId: string
  /** `null` en los items encolados por una versión anterior, que no guardaba el número. */
  shortId: string | null
  /** El `detail` del Problem Details tal cual llegó del servidor. */
  detail: string
  /** Cuándo se descartó (ms epoch). */
  at: number
  /** Sigue en la cola: el servidor lleva rato fallando y aún no se sabe si quedó. Se quita solo al resolverse. */
  pending?: true
  /** No se sabe si quedó y el teléfono no pudo guardarla para reenviarla: nadie la va a comprobar solo. */
  unsaved?: true
  /** Presente solo si lo descartado no fue una entrega, sino «el cliente no apareció». */
  action?: 'no_show'
  /** El `user.id` del motorizado que encoló la entrega. `null`: no se sabe, y no se le enseña a nadie. */
  ownerId: string | null
}

/** Lo que pinta el aviso: además, si quedó guardado en el teléfono o solo vive en esta sesión. */
export interface DiscardedDeliveryNotice extends DiscardedDelivery {
  persisted: boolean
}

const STORAGE_KEY = 'tindivo.drv.discarded-deliveries.v1'
const CHANGE_EVENT = 'tindivo:drv:discarded-deliveries'

/** Los avisos de esta pestaña, aunque `localStorage` no los haya aceptado (D-004). */
const memory = new Map<string, DiscardedDelivery>()

function readAll(): DiscardedDelivery[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? (parsed as DiscardedDelivery[]) : []
  } catch {
    return []
  }
}

function writeAll(list: DiscardedDelivery[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch (err) {
    // Lleno o bloqueado: el aviso sigue en `memory` y dice que no está guardado.
    console.error('[offline] no se pudo guardar el aviso de una entrega descartada', err)
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT))
}

/** Los avisos de la cuenta con sesión; sin sesión, ninguno. */
export function listDiscardedDeliveries(): DiscardedDeliveryNotice[] {
  const owner = sessionOwner()
  if (owner == null) return []
  const stored = readAll()
  const storedKeys = new Set(stored.map((d) => d.key))
  const all: DiscardedDeliveryNotice[] = [
    ...stored.map((d) => ({ ...d, persisted: true })),
    ...[...memory.values()]
      .filter((d) => !storedKeys.has(d.key))
      .map((d) => ({ ...d, persisted: false })),
  ]
  // Un pendiente que ya no está en la cola se resolvió, quizá en otra pestaña: su aviso ya no es cierto.
  const queued = new Set(peekAll().map((i) => i.key))
  return all.filter((d) => d.ownerId === owner && (!d.pending || queued.has(d.key)))
}

export function recordDiscardedDelivery(item: DiscardedDelivery) {
  // Primero en memoria: si guardar falla, el aviso no se pierde (D-004).
  memory.set(item.key, item)
  // La misma clave no se apunta dos veces (un flush repetido no duplica el aviso).
  writeAll([...readAll().filter((d) => d.key !== item.key), item])
}

export function dismissDiscardedDelivery(key: string) {
  memory.delete(key)
  writeAll(readAll().filter((d) => d.key !== key))
}

/**
 * Avisa de cambios en esta pestaña (evento propio), en otras (`storage`) y al cambiar de sesión. Devuelve la baja.
 */
export function subscribeDiscardedDeliveries(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) onChange()
  }
  window.addEventListener(CHANGE_EVENT, onChange)
  window.addEventListener('storage', onStorage)
  const offSession = subscribeSessionScope(onChange)
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange)
    window.removeEventListener('storage', onStorage)
    offSession()
  }
}

export function resetDiscardedDeliveriesMemoryForTests() {
  memory.clear()
}
