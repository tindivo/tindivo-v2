/**
 * El envío de un pedido cuya respuesta se puede perder: uno pendiente por cuenta. Es el `OrderAttemptLedger` de Android,
 * en la web.
 *
 * El servidor guarda la clave en la misma operación que crea el pedido, así que una clave nunca crea dos. Por eso la regla
 * es una: **la clave no cambia hasta que consta qué pasó con ella** o hasta que vence. De ahí sale todo:
 *
 * | El servidor contesta          | Qué se hace                                                                      |
 * |-------------------------------|----------------------------------------------------------------------------------|
 * | 2xx                           | Ese pedido es de lo que se acaba de mandar: se abre y se vacía esa bolsa         |
 * | no (4xx)                      | Esto no creó nada, y la clave sigue sirviendo. Los demás envíos con ella, si hay, siguen pendientes |
 * | la clave ya se usó            | Lo creó otro envío: se pregunta cuál es. Nunca se manda con otra clave           |
 * | nada (red, 5xx)               | Queda pendiente                                                                  |
 *
 * | Al preguntar por la clave     | Qué se hace                                                                      |
 * |-------------------------------|----------------------------------------------------------------------------------|
 * | hay pedido y sigue vivo       | Se abre y se vacía su bolsa. Si no consta cuál es, la persona dice si hace otro  |
 * | hay pedido y ya terminó       | Resuelto: este toque es un pedido nuevo                                          |
 * | no consta                     | Se manda con la misma clave. Si ya se sabía que existe, a «Mis pedidos»          |
 * | no se pudo saber              | No se manda ni se abre nada                                                      |
 *
 * Con varias pestañas, cada una quita solo sus envíos y solo resuelve la clave por la que preguntó.
 */
interface Send {
  /** Huella de la bolsa que salió. Vacía: no consta. */
  bag: string
  at: number
}

/** Una clave y los envíos hechos con ella que pudieron crear el pedido: los que siguen sin respuesta. */
export interface Attempt {
  key: string
  sends: Send[]
}

export interface PlacedOrder {
  id: string
  shortId: string
}

/** Lo que se sabe al preguntar por una clave. */
export type Found =
  /** `closed: null`: no se pudo leer cómo va. */
  | { is: 'order'; order: PlacedOrder; closed: boolean | null }
  /** Esa clave no creó nada, o el servidor todavía no sabe responder a esto (404). */
  | { is: 'no-record' }
  | { is: 'unreachable' }

/** Lo que contestó el servidor al mandar el pedido. `rejected`: seguro que esto no lo creó. */
export type Answer =
  | { is: 'created'; order: PlacedOrder }
  | { is: 'rejected'; error: unknown }
  | { is: 'conflict' }
  | { is: 'lost' }

export interface OrderServer {
  ask: (key: string) => Promise<Found>
  isClosed: (order: PlacedOrder) => Promise<boolean | null>
  post: (key: string) => Promise<Answer>
}

export type Next =
  /** Mandar: con la clave pendiente o con una nueva. */
  | { do: 'send' }
  /** `bag`: la que hay que vaciar. */
  | { do: 'open'; order: PlacedOrder; bag: string }
  | { do: 'wait' }
  /**
   * El pedido de `key` existe y no se abre: que lo vea en «Mis pedidos». Sigue pendiente hasta `releaseAttempt`.
   * `bag`: la suya. `null`: no consta cuál entró, y otro pedido sale solo si la persona lo confirma.
   */
  | { do: 'orders'; key: string; bag: string | null }
  | { do: 'tell'; error: unknown }

/** Antes de mandar: ¿qué fue de lo pendiente? */
export async function resumeOrder(
  account: string,
  server: Pick<OrderServer, 'ask'>,
): Promise<Next> {
  const pending = readAttempt(account)
  if (!pending) return { do: 'send' }
  return resolve(account, pending.key, await server.ask(pending.key), false)
}

/** Manda la bolsa. `send`: lo de antes ya terminó y hay que empezar de nuevo, con otra clave. */
export async function sendOrder(account: string, bag: string, server: OrderServer): Promise<Next> {
  const before = readAttempt(account)
  const key = before?.key ?? sinGastar.get(account) ?? crypto.randomUUID()
  sinGastar.delete(account)
  const mine: Send = { bag, at: Date.now() }
  /** Uno que no se sabe de qué bolsa fue, con la hora de lo pendiente. */
  const unknown: Send = { bag: '', at: before?.sends.at(-1)?.at ?? mine.at }
  // La clave es de esta pestaña y ya no está guardada: otra la resolvió, y no consta qué bolsas salieron con ella.
  const gone = before && guardados()[account]?.key !== key ? [unknown] : []
  // Antes de la petición: la página se puede cerrar con ella en camino.
  update(account, key, (sends) => [...(sends.length ? sends : gone), mine])
  const answer = await server.post(key)
  switch (answer.is) {
    case 'created': {
      // Lo mismo mandado otra vez devuelve el pedido de antes, que pudo terminar.
      const closed = before !== null && (await server.isClosed(answer.order)) === true
      releaseAttempt(account, key)
      return closed ? { do: 'send' } : { do: 'open', order: answer.order, bag }
    }
    case 'rejected':
      if (onlyMine(account, key, mine)) sinGastar.set(account, key)
      update(account, key, (sends) => without(sends, mine))
      return { do: 'tell', error: answer.error }
    case 'conflict':
      // Existe, y no lo creó este. Se quita con su hora: lo pendiente vence cuando iba a vencer.
      update(account, key, (sends) => {
        const others = without(sends, mine)
        return others.length ? others : [unknown]
      })
      return resolve(account, key, await server.ask(key), true)
    case 'lost':
      return { do: 'wait' }
  }
}

/** `exists`: el servidor ya dijo que esa clave creó un pedido. */
function resolve(account: string, key: string, found: Found, exists: boolean): Next {
  if (found.is === 'unreachable') return { do: 'wait' }
  const bag = creator(account, key)
  if (found.is === 'no-record') return exists ? { do: 'orders', key, bag } : { do: 'send' }
  if (found.closed === null) return { do: 'wait' }
  if (!found.closed && bag === null) return { do: 'orders', key, bag }
  releaseAttempt(account, key)
  return found.closed || bag === null ? { do: 'send' } : { do: 'open', order: found.order, bag }
}

function without(sends: Send[], mine: Send): Send[] {
  const i = sends.findIndex((s) => s.bag === mine.bag && s.at === mine.at)
  return sends.filter((_, j) => j !== i)
}

/**
 * Se guarda la clave y, de cada envío, la huella de la bolsa y la hora: nada de la persona ni de lo que pidió. Por eso no
 * se borra al salir de la cuenta, y quien vuelve a entrar no repite el pedido. Dura media hora desde el último envío sin
 * respuesta, que alcanza para «se cortó la señal, recargué y volví a confirmar»; el servidor recuerda la clave siete días
 * (0250).
 */
const DURA_MS = 30 * 60_000
const CLAVE = 'tindivo-pedido-pendiente'

/** Lo que mandó esta pestaña y no ha resuelto, por si lo resolvió otra o el navegador no deja guardar. */
const propio = new Map<string, Attempt>()
/** La clave de un envío que el servidor rechazó: no creó nada con ella, y la usa el siguiente. */
const sinGastar = new Map<string, string>()
let sinGuardar = false

const vigente = (a: Attempt | undefined): a is Attempt =>
  typeof a?.key === 'string' &&
  Array.isArray(a.sends) &&
  a.sends.some(({ at }) => Date.now() - at >= 0 && Date.now() - at < DURA_MS)

function guardados(): Record<string, Attempt> {
  try {
    return JSON.parse(localStorage.getItem(CLAVE) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

/** Con cada cambio se borran también los vencidos. */
function guardar(account: string, attempt: Attempt | null): void {
  const { [account]: _, ...otros } = guardados()
  const quedan = Object.entries(attempt ? { ...otros, [account]: attempt } : otros).filter(
    ([, a]) => vigente(a),
  )
  try {
    if (quedan.length) localStorage.setItem(CLAVE, JSON.stringify(Object.fromEntries(quedan)))
    else localStorage.removeItem(CLAVE)
    sinGuardar = false
  } catch {
    sinGuardar = true
  }
}

/** Lo de esta pestaña y, si no tiene nada pendiente, lo que dejó otra o una visita anterior. */
export function readAttempt(account: string): Attempt | null {
  const mio = propio.get(account)
  const guardado = guardados()[account]
  if (vigente(mio) && mio.key !== guardado?.key) return mio
  return vigente(guardado) ? guardado : null
}

/** La única bolsa que pudo crear el pedido de `key`. `null`: hay varias, u otra pestaña ya resolvió esa clave. */
function creator(account: string, key: string): string | null {
  const attempt = sinGuardar ? propio.get(account) : guardados()[account]
  const bags = new Set(attempt?.key === key ? attempt.sends.map((s) => s.bag) : [])
  const [bag] = bags
  return (bags.size === 1 && bag) || null
}

/** Con esa clave no hay más envío que este. Si ya no está guardada, otra pestaña la usó y pudo crear un pedido. */
function onlyMine(account: string, key: string, mine: Send): boolean {
  const attempt = sinGuardar ? propio.get(account) : guardados()[account]
  return attempt?.key === key && !without(attempt.sends, mine).length
}

/** Cambia los envíos de `key`. Lo que haya con otra clave es de otra pestaña y no se toca. */
function update(account: string, key: string, change: (sends: Send[]) => Send[]): void {
  /** `undefined`: no se toca. */
  const next = (a: Attempt | undefined): Attempt | null | undefined => {
    if (a?.key !== key && vigente(a)) return undefined
    const sends = change(a?.key === key ? a.sends : [])
    return sends.length ? { key, sends } : null
  }
  const mio = next(propio.get(account))
  if (mio) propio.set(account, mio)
  else if (mio === null) propio.delete(account)
  const guardado = next(guardados()[account])
  if (guardado !== undefined) guardar(account, guardado)
}

/** Ya consta qué pasó con `key`, o la persona fue a ver sus pedidos o confirmó que quiere otro. */
export function releaseAttempt(account: string, key: string): void {
  update(account, key, () => [])
}

/** Se borró la cuenta. */
export function forgetAccount(account: string): void {
  sinGastar.delete(account)
  propio.delete(account)
  guardar(account, null)
}

/** Al abrir la app: quita del aparato lo que ya venció. */
export function dropExpiredAttempts(): void {
  for (const [account, attempt] of Object.entries(guardados())) {
    if (!vigente(attempt)) guardar(account, null)
  }
}
