/**
 * Una lista en `localStorage` con UNA CLAVE POR ELEMENTO (CAX-D-005).
 *
 * Con la lista entera en una sola clave, dos pestañas que la leían a la vez y escribían cada una su versión se pisaban:
 * la segunda borraba la entrega que acababa de guardar la primera. `localStorage` no tiene transacciones, pero escribir
 * o borrar una clave no toca las demás: añadir y quitar ya no leen antes de escribir.
 *
 * LO GUARDADO CON EL FORMATO ANTERIOR (`v1Key`, la lista entera) se sigue leyendo donde está; no se migra. Cambiar uno
 * de esos elementos escribe su clave propia, que gana a la de la lista. LA LISTA NUNCA SE REESCRIBE NI SE BORRA: una
 * pestaña que siga abierta con la versión anterior aún le añade entregas, y reescribirla podría llevarse una por
 * delante. Lo que se retira se marca aparte (`retiredPrefix`).
 *
 * Desde aquí no se puede saber si queda alguna pestaña con esa versión, así que tampoco se limpia: la lista ya no crece
 * y las marcas son una por elemento suyo. Se borran juntas en la versión que deje de leer `v1Key`. Lo que no se puede
 * garantizar: la versión anterior no entiende las marcas y puede reenviar lo ya retirado. Lo ya hecho, el servidor lo
 * niega.
 *
 * LA VERSIÓN ANTERIOR NO VE LO GUARDADO AQUÍ, y no se le deja una copia en `v1Key` (D-R2-4): firma lo guardado con la
 * cuenta que esté dentro, lo descarta sin avisar ante cualquier error del servidor y, para dejársela, habría que
 * reescribir la lista. Lo guardado no se pierde: sale al volver a esta versión. Cómo volver atrás sin dejar entregas
 * esperando: `Docs/operacion/deploy.md` §3.1.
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
  const retiredPrefix = `${v1Key}.retired:`
  /** Lo retirado cuya marca no cupo: vale para esta pestaña; al recargar se le vuelve a preguntar al servidor. */
  const retiredHere = new Set<string>()

  function v1(): T[] {
    const list = parse(localStorage.getItem(v1Key))
    if (!Array.isArray(list)) return []
    return list
      .filter(hasKey<T>)
      .filter((e) => !retiredHere.has(e.key) && !localStorage.getItem(retiredPrefix + e.key))
  }

  function markRetired(key: string): boolean {
    try {
      localStorage.setItem(retiredPrefix + key, '1')
      return true
    } catch {
      return false
    }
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
        // La marca, antes: al revés, otra pestaña vería un instante la versión de la lista como pendiente.
        const unmarked = v1().some((e) => e.key === key) && !markRetired(key)
        localStorage.removeItem(prefix + key)
        // Estaba lleno: quizá quepa en lo que se acaba de liberar.
        if (unmarked && !markRetired(key)) retiredHere.add(key)
      } catch {
        // Bloqueado: tampoco se puede leer, así que no hay nada que quitar.
      }
    },
    owns: (storageKey) =>
      storageKey === null || storageKey.startsWith(v1Key) || storageKey.startsWith(prefix),
  }
}
