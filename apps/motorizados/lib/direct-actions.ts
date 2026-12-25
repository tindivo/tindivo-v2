/**
 * Lo que el motorizado ya hizo, o está haciendo, con cada pedido (D-R2-3). La cola solo ve lo que quedó pendiente: un
 * «soltar» colgado que se guardaba después de confirmarse «Llegué» no encontraba nada posterior y salía, y el pedido
 * cambiaba de manos con el motorizado ya en el local.
 *
 * Cada acción se apunta AL TOCARLA con su sitio (`takePlace`) y, si el servidor la registra, queda como hecha. Mientras
 * una viaja, lo guardado de ese pedido espera: aún no se sabe si vale. Una clave por acción, como la cola
 * (`entry-store.ts`): dos pestañas no se pisan, y ninguna lee antes de escribir.
 */
const PREFIX = 'tindivo.drv.direct.v1:'

/** Leer la sesión (hasta 25 s sin red) más el plazo de la petición (15 s). Pasado esto, la pestaña murió o se congeló. */
const IN_FLIGHT_MS = 45_000
/** Una pestaña congelada puede despertar horas después y guardar lo que tenía colgado. */
const KEPT_MS = 24 * 60 * 60_000

export interface DirectAction {
  key: string
  orderId: string
  action: string
  /** Su sitio (`takePlace`). */
  ts: number
  /** De quién es. Solo en lo hecho: al tocar puede no saberse aún. */
  ownerId?: string
  done?: true
}

type Stored = DirectAction & { at: number }

/** Lo que `localStorage` no aceptó: vale en esta pestaña. */
const memory = new Map<string, Stored>()

function put(entry: DirectAction): void {
  const stored = { ...entry, at: Date.now() }
  try {
    localStorage.setItem(PREFIX + entry.key, JSON.stringify(stored))
    memory.delete(entry.key)
  } catch {
    memory.set(entry.key, stored)
  }
}

function drop(key: string): void {
  memory.delete(key)
  try {
    localStorage.removeItem(PREFIX + key)
  } catch {
    // Bloqueado: tampoco se puede leer.
  }
}

function all(): Stored[] {
  const found = new Map<string, Stored>()
  try {
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(PREFIX)) continue
      const entry = JSON.parse(localStorage.getItem(name) ?? 'null') as Stored | null
      if (entry) found.set(entry.key, entry)
    }
  } catch {
    // Bloqueado: queda lo de esta pestaña.
  }
  for (const entry of memory.values()) found.set(entry.key, entry)
  return [...found.values()]
}

/** En valor absoluto: si el reloj del teléfono se atrasó, la hora guardada queda en el futuro y no vencería. */
const age = (entry: Stored) => Math.abs(Date.now() - entry.at)

/** Se llama al tocar, antes de la primera espera. De paso borra lo que ya no puede hacer falta. */
export function startDirect(entry: DirectAction): void {
  for (const old of all()) if (age(old) > KEPT_MS) drop(old.key)
  put(entry)
}

/** El servidor la registró, directa o desde la cola. */
export function directDone(entry: DirectAction & { ownerId: string }): void {
  put({ ...entry, done: true })
}

/** Ya no viaja. Lo que quedó hecho se conserva. */
export function endDirect(key: string): void {
  if (!all().find((e) => e.key === key)?.done) drop(key)
}

/** ¿Viaja ahora algo de ese pedido, desde cualquier pestaña? */
export function isDirectInFlight(orderId: string): boolean {
  return all().some((e) => !e.done && e.orderId === orderId && age(e) < IN_FLIGHT_MS)
}

/** Lo que esa cuenta hizo con ese pedido después de `ts`. */
export function doneAfter(item: { ownerId?: string; orderId: string; ts: number }): DirectAction[] {
  return all().filter(
    (e) => e.done && e.ownerId === item.ownerId && e.orderId === item.orderId && e.ts > item.ts,
  )
}

/** El último sitio apuntado, de cualquier pestaña. */
export function lastDirectPlace(): number {
  return Math.max(0, ...all().map((e) => e.ts))
}
