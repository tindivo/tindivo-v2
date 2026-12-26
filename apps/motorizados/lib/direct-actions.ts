/**
 * Lo que el motorizado ya hizo, o está haciendo, con cada pedido (D-R2-3). La cola solo ve lo que quedó pendiente: un
 * «soltar» colgado que se guardaba después de confirmarse «Llegué» no encontraba nada posterior y salía, y el pedido
 * cambiaba de manos con el motorizado ya en el local.
 *
 * Cada acción se apunta AL TOCARLA con su sitio (`takePlace`) y, si el servidor la registra, queda como hecha. Mientras
 * una viaja, lo guardado de ese pedido espera: aún no se sabe si vale. Una clave por acción, como la cola
 * (`entry-store.ts`): dos pestañas no se pisan, y ninguna lee antes de escribir.
 *
 * AL REVÉS TAMBIÉN: un «soltar» que ya salió, directo o desde la cola, no se puede retirar. Lo que se toque después de
 * ese pedido lo espera (`earlierSettled`); si no, entraría detrás y el pedido cambiaría de manos ya confirmado. Y las que
 * esperan salen en el orden en que se tocaron: cada una espera a todas las anteriores. Solo se espera hacia atrás, así
 * que nunca se esperan entre sí. Un «soltar» no espera a nadie.
 *
 * SI EL TELÉFONO DA POR FALLIDO UN «SOLTAR» QUE EL SERVIDOR AÚN ESTÁ PROCESANDO, lo para el servidor: cada «soltar» lleva
 * lo que el motorizado veía al tocarlo (`orders/release-seen.ts`) y se rechaza si después llegó, o lo soltó y lo volvió a
 * tomar.
 *
 * LO QUE NO SE PUEDE EVITAR DESDE EL TELÉFONO:
 * - Si el reloj del teléfono salta más de 45 s, lo que viaja deja de contar y no se espera.
 * - Con el almacenamiento lleno, el apunte vale solo en su pestaña: otra no lo ve.
 */
const PREFIX = 'tindivo.drv.direct.v1:'

/** Leer la sesión (hasta 25 s sin red) más el plazo de la petición (15 s). Pasado esto, la pestaña murió o se congeló. */
const IN_FLIGHT_MS = 45_000
/**
 * Lo más que una acción espera a las anteriores de ese pedido, desde su propio toque: no se suma en cadena. Más que el
 * plazo de una petición (15 s): pasado esto, lo normal es que la pestaña que enviaba muriera o se congelara, y no se sabe
 * si entró. Entonces se envía: una entrega o un cobro no se retienen más, y si un «soltar» entró, el servidor niega la
 * acción y se dice.
 */
const EARLIER_WAIT_MS = 20_000
/** Cada cuánto se mira. Lo puede estar enviando otra pestaña. */
const EARLIER_POLL_MS = 100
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

/** Solo lo que hace falta para ordenar: el pago, el importe o la ubicación no se quedan aquí tras cerrar sesión. */
function put({ key, orderId, action, ts, ownerId, done }: DirectAction): void {
  const entry = { key, orderId, action, ts, ownerId, done }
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

/** Una entrada ilegible no puede tapar las demás, ni dar un sitio que no es un número. */
function parse(name: string): Stored | null {
  try {
    const entry = JSON.parse(localStorage.getItem(name) ?? 'null') as Stored | null
    const valid =
      entry?.key === name.slice(PREFIX.length) &&
      Number.isFinite(entry.ts) &&
      Number.isFinite(entry.at)
    return valid ? entry : null
  } catch {
    return null
  }
}

function all(): Stored[] {
  const found = new Map<string, Stored>()
  let names: string[] = []
  try {
    names = Object.keys(localStorage).filter((name) => name.startsWith(PREFIX))
  } catch {
    // Bloqueado: queda lo de esta pestaña.
  }
  for (const name of names) {
    const entry = parse(name)
    if (entry) found.set(entry.key, entry)
    else drop(name.slice(PREFIX.length))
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

/** Lo que viaja ahora de ese pedido, desde cualquier pestaña. */
function inFlight(orderId: string): Stored[] {
  return all().filter((e) => !e.done && e.orderId === orderId && age(e) < IN_FLIGHT_MS)
}

/** ¿Viaja ahora algo de ese pedido? `except` es la marca de quien pregunta. */
export function isDirectInFlight(orderId: string, except?: string): boolean {
  return inFlight(orderId).some((e) => e.key !== except)
}

/** ¿Viaja, o espera para salir, una acción de este tipo con ese pedido? */
export function isActionInFlight(orderId: string, action: string): boolean {
  return inFlight(orderId).some((e) => e.action === action)
}

/** ¿Viaja, o espera para salir, esta misma acción? */
export function isTravelling({ key, orderId }: { key: string; orderId: string }): boolean {
  return inFlight(orderId).some((e) => e.key === key)
}

/** ¿La registró ya el servidor? Otra pestaña pudo enviar la copia guardada (`hold`) mientras esta estaba congelada. */
export function isDirectDone(key: string): boolean {
  return all().some((e) => e.key === key && e.done)
}

/** ¿Viaja, o espera para salir, algo de ese pedido tocado después de este «soltar»? Siguió con él. */
export function isFollowedInFlight(release: { orderId: string; ts: number }): boolean {
  return inFlight(release.orderId).some((e) => e.action !== 'release' && e.ts > release.ts)
}

/** ¿Viaja, o espera para salir, algo de ese pedido tocado antes de `ts`? */
export function isEarlierInFlight(orderId: string, ts: number): boolean {
  return inFlight(orderId).some((e) => e.ts < ts)
}

/** Espera a que todo eso termine, bien o mal, o a que pase el plazo. */
export async function earlierSettled(orderId: string, ts: number): Promise<void> {
  // No con `Date`: el reloj del teléfono puede moverse mientras tanto.
  const start = performance.now()
  while (isEarlierInFlight(orderId, ts) && performance.now() - start < EARLIER_WAIT_MS) {
    await new Promise((r) => setTimeout(r, EARLIER_POLL_MS))
  }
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
