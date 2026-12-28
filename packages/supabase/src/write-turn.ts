import { DEFAULT_COOKIE_OPTIONS, parseCookieHeader, serializeCookieHeader } from '@supabase/ssr'

/** Lo que se espera a quien tiene el turno. Escribir es síncrono: si tarda más, está congelado (un móvil en segundo plano). */
const TURN_MS = 5_000
/** Lo que tarda, de sobra, una cookie en verse desde las demás pestañas. */
const SETTLE_MS = 100
const MAX_TIMEOUTS = 3
const MAX_TRIES = 12

type Outcome = 'done' | 'moved' | 'busy' | 'timeout' | 'unusable'

/** Ni se escribió ni se sabe cuándo se podrá: una pestaña está congelada a mitad de escribir. */
export class WriteStuckError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Comparar y escribir la sesión, de uno en uno entre todas las pestañas (CAX-B-007). `task` es síncrona: compara con lo
 * que haya al llegarle el turno. Recibe `late` si esta pestaña estuvo congelada esperando.
 *
 * El turno es un Web Lock, y a quien lo tiene congelado NO se le quita: quitárselo no para su código, y al despertar
 * escribiría encima de quien entró después. En su lugar se cambia de turno, y solo si no estaba escribiendo:
 *
 * - Quien escribe deja una marca, mira que el turno siga siendo el suyo, escribe y quita la marca.
 * - Quien se cansa de esperar toma el candado del turno siguiente, lo anuncia y mira las marcas.
 *
 * Así, o el congelado ve al despertar que el turno cambió y vuelve a la cola, o el que espera ve su marca y no escribe.
 * En el segundo caso se lanza `WriteStuckError`: hace falta que el sistema parara el proceso en el milisegundo que dura
 * la escritura, y se arregla en cuanto esa pestaña despierta o se cierra.
 *
 * Solo se marca con el candado de ese turno en la mano. Por eso, si el candado está libre, la marca es de una pestaña que
 * murió, y quien lo toma la puede quitar.
 *
 * Si una cookie tardara más que `SETTLE_MS` en verse, volvería la ventana. Medido en Chromium 151 de Playwright, sin
 * ventana y entre procesos distintos (600 muestras por caso): 2,7 ms como mucho sin carga, y 4,8 ms con CPU, red y
 * cookies a tope. Sin medir: Android, Safari, Firefox y Chrome con ventana.
 *
 * El turno y las marcas van en cookies de sesión porque se leen al momento desde cualquier pestaña; `localStorage`, no.
 *
 * Sin Web Locks (están desde Chrome 69 y Safari 15.4, pero solo con HTTPS o en `localhost`) queda, frente a otra pestaña,
 * la ventana de una escritura. Igual frente a una con la versión anterior, que sí quita el turno.
 */
export function createWriteTurn(storageKey: string) {
  const turnCookie = `${storageKey}-write-turn`
  const markPrefix = `${storageKey}-writing-`
  /** El primero se llama como en la versión anterior: con ella también se hace cola. */
  const lockOf = (turn: number) => `tindivo:${storageKey}:write${turn === 0 ? '' : `:${turn}`}`

  const put = (name: string, text: string, maxAge?: number) => {
    // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store es asíncrona, y aquí no puede haber esperas.
    document.cookie = serializeCookieHeader(name, text, { ...DEFAULT_COOKIE_OPTIONS, maxAge })
  }
  const cookies = () => parseCookieHeader(document.cookie)
  const readTurn = () => Number(cookies().find((c) => c.name === turnCookie)?.value) || 0
  const marks = () => cookies().flatMap((c) => (c.name.startsWith(markPrefix) ? [c.name] : []))

  /** Quita las marcas de quien murió escribiendo. Dice si no queda ninguna. */
  async function clearMarks(locks: LockManager): Promise<boolean> {
    await sleep(SETTLE_MS)
    for (const mark of marks()) {
      const lock = lockOf(Number(mark.slice(markPrefix.length)))
      await locks
        .request(lock, { ifAvailable: true }, (free) => {
          if (!free) return
          put(mark, '', 0)
          // El siguiente que tome este turno pone la misma marca: que no se la lleve este borrado si llega después.
          return sleep(SETTLE_MS)
        })
        .catch(() => {})
    }
    return marks().length === 0
  }

  /** Hace `use` con el candado del turno. Si se lo quitó una pestaña de la versión anterior, cuenta como cambiado. */
  async function hold(locks: LockManager, turn: number, use: () => Outcome | Promise<Outcome>) {
    const wait = new AbortController()
    const timer = setTimeout(() => wait.abort(), TURN_MS)
    let isOver = false
    let used: { outcome: Outcome } | { error: unknown } | undefined
    try {
      await locks.request(lockOf(turn), { signal: wait.signal }, async () => {
        clearTimeout(timer)
        if (isOver) return
        try {
          used = { outcome: await use() }
        } catch (error) {
          used = { error }
        }
      })
    } catch (error) {
      clearTimeout(timer)
      isOver = true
      if (!used) {
        if (wait.signal.aborted) return 'timeout'
        return (error as { name?: string } | null)?.name === 'AbortError' ? 'moved' : 'unusable'
      }
    }
    if (used && 'error' in used) throw used.error
    return used?.outcome ?? 'moved'
  }

  return async function alone(task: (late: boolean) => void): Promise<void> {
    const locks = globalThis.navigator?.locks
    if (!locks) return task(false)
    const start = Date.now()
    let timeouts = 0
    let isLate = false
    let turn = readTurn()
    /** El turno que se da por congelado, mientras se cambia al siguiente. */
    let from: number | null = null

    const write = (): Outcome => {
      const mark = `${markPrefix}${turn}`
      put(mark, '1')
      try {
        if (readTurn() !== turn) return 'moved'
        if (marks().some((m) => m !== mark)) return 'busy'
        // El segundo de margen es para que quien espera despierto y se cansa no cuente como congelado.
        const patience = timeouts > 0 ? TURN_MS * timeouts + 1_000 : TURN_MS
        task(isLate || Date.now() - start > patience)
        return 'done'
      } finally {
        put(mark, '', 0)
      }
    }
    const move = async (): Promise<Outcome> => {
      if (readTurn() !== from) return 'moved'
      put(turnCookie, String(turn))
      await sleep(SETTLE_MS)
      if (readTurn() !== turn) return 'moved'
      if (marks().length === 0) return write()
      put(turnCookie, String(from))
      return 'busy'
    }

    for (let tries = 0; tries < MAX_TRIES; tries++) {
      const outcome = await hold(locks, turn, from === null ? write : move)
      if (outcome === 'done') return
      if (outcome === 'unusable') return task(true)
      if (outcome === 'timeout') {
        timeouts++
        if (marks().length > 0 && !(await clearMarks(locks))) break
        if (timeouts === MAX_TIMEOUTS) break
        from = readTurn()
        turn = Math.max(turn, from) + 1
        continue
      }
      if (outcome === 'busy') await clearMarks(locks)
      else if (from === null) isLate = true
      from = null
      turn = readTurn()
    }
    throw new WriteStuckError('Otra pestaña se quedó a mitad de guardar la sesión')
  }
}
