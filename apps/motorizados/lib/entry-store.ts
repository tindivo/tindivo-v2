/**
 * Una lista en `localStorage` con UNA CLAVE POR ELEMENTO (CAX-D-005).
 *
 * Con la lista entera en una sola clave, dos pestañas que la leían a la vez y escribían cada una su versión se pisaban:
 * la segunda borraba la entrega que acababa de guardar la primera. `localStorage` no tiene transacciones, pero escribir
 * o borrar una clave no toca las demás: añadir y quitar ya no leen antes de escribir.
 *
 * LO GUARDADO CON EL FORMATO ANTERIOR (`v1Key`, la lista entera) se sigue leyendo donde está; no se migra. Cambiar uno
 * de esos elementos escribe su clave propia, que gana a la de la lista. La lista solo se reescribe para quitarle algo:
 * si dos pestañas lo hacen a la vez, puede reaparecer lo ya resuelto, nunca perderse lo pendiente.
 */
export interface EntryStore<T> {
  /** De la más antigua a la más nueva. */
  all: () => T[]
  /** `false`: `localStorage` está lleno o bloqueado y no se guardó nada. */
  put: (entry: T) => boolean
  drop: (key: string) => void
  /** ¿El evento `storage` con esta clave es de esta lista? `null` es «se borró todo». */
  owns: (storageKey: string | null) => boolean
}

function parse(raw: string | null): unknown {
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function hasKey<T extends { key: string }>(value: unknown): value is T {
  return typeof value === 'object' && value !== null && 'key' in value
}

export function createEntryStore<T extends { key: string }>(opts: {
  prefix: string
  v1Key: string
  /** Cuándo entró (ms). */
  time: (entry: T) => number
}): EntryStore<T> {
  const { prefix, v1Key, time } = opts

  function v1(): T[] {
    const list = parse(localStorage.getItem(v1Key))
    return Array.isArray(list) ? list.filter(hasKey<T>) : []
  }

  return {
    all() {
      try {
        const entries = new Map<string, T>()
        const order = new Map<string, number>()
        // En la lista anterior manda la posición, no la hora: el reloj del teléfono puede haberse atrasado.
        let last = Number.NEGATIVE_INFINITY
        for (const entry of v1()) {
          last = Math.max(last, time(entry))
          entries.set(entry.key, entry)
          order.set(entry.key, last)
        }
        const storageKeys = Array.from({ length: localStorage.length }, (_, i) =>
          localStorage.key(i),
        )
        for (const storageKey of storageKeys) {
          if (!storageKey?.startsWith(prefix)) continue
          const entry = parse(localStorage.getItem(storageKey))
          if (!hasKey<T>(entry)) continue
          entries.set(entry.key, entry)
          if (!order.has(entry.key)) order.set(entry.key, time(entry))
        }
        return [...entries.values()].sort(
          (a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0),
        )
      } catch {
        return []
      }
    },
    put(entry) {
      try {
        localStorage.setItem(prefix + entry.key, JSON.stringify(entry))
        return true
      } catch {
        return false
      }
    },
    drop(key) {
      try {
        localStorage.removeItem(prefix + key)
        const old = v1()
        const rest = old.filter((e) => e.key !== key)
        if (rest.length === old.length) return
        if (rest.length > 0) localStorage.setItem(v1Key, JSON.stringify(rest))
        else localStorage.removeItem(v1Key)
      } catch {
        // Bloqueado: tampoco se puede leer, así que no hay nada que quitar.
      }
    },
    owns: (storageKey) =>
      storageKey === null || storageKey === v1Key || storageKey.startsWith(prefix),
  }
}
