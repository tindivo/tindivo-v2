'use client'

/**
 * Entregas que se encolaron sin señal y que el servidor NEGÓ al reconectar.
 *
 * La cola offline (`transitions.ts`) descarta el item ante un 4xx/5xx, y está bien que no lo reintente: el servidor
 * ya dio su veredicto. Lo que no puede pasar es que se pierda en silencio. El caso que lo destapó: el motorizado
 * entrega sin señal con la hoja vieja y registra efectivo; mientras, el negocio confirma el Yape; al volver la señal
 * la 0303 niega la entrega (`payment_already_confirmed`) y el pedido vuelve a «recogido» sin que nadie se lo diga.
 *
 * Por eso se guardan aquí, en `localStorage` (sobreviven a una recarga y a cerrar la app), con el texto que mandó el
 * servidor, hasta que el motorizado cierra el aviso. Solo `deliver`: es dinero y es la única acción cuyo rechazo
 * deja al motorizado creyendo que terminó.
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
}

const STORAGE_KEY = 'tindivo.drv.discarded-deliveries.v1'
const CHANGE_EVENT = 'tindivo:drv:discarded-deliveries'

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
  } catch {
    // localStorage lleno o bloqueado: el aviso vive solo hasta que se repinte.
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT))
}

export function listDiscardedDeliveries(): DiscardedDelivery[] {
  return readAll()
}

export function recordDiscardedDelivery(item: DiscardedDelivery) {
  // La misma clave no se apunta dos veces (un flush repetido no duplica el aviso).
  writeAll([...readAll().filter((d) => d.key !== item.key), item])
}

export function dismissDiscardedDelivery(key: string) {
  writeAll(readAll().filter((d) => d.key !== key))
}

/** Avisa de cambios en esta pestaña (evento propio) y en otras (`storage`). Devuelve la baja. */
export function subscribeDiscardedDeliveries(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) onChange()
  }
  window.addEventListener(CHANGE_EVENT, onChange)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange)
    window.removeEventListener('storage', onStorage)
  }
}
