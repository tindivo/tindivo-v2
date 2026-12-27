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
 * | no (4xx)                      | Esto no creó nada. Lo de antes, si había, sigue pendiente                        |
 * | la clave ya se usó            | Existe el pedido de antes: se pregunta cuál es. Nunca se manda con otra clave    |
 * | nada (red, 5xx)               | Queda pendiente                                                                  |
 *
 * | Al preguntar por la clave     | Qué se hace                                                                      |
 * |-------------------------------|----------------------------------------------------------------------------------|
 * | hay pedido y sigue vivo       | Se abre; se vacía la bolsa solo si es la suya                                    |
 * | hay pedido y ya terminó       | Resuelto: este toque es un pedido nuevo                                          |
 * | no consta                     | Se manda con la misma clave. Si ya se sabía que existe, a «Mis pedidos»          |
 * | no se pudo saber              | No se manda ni se abre nada                                                      |
 */
export interface Attempt {
  key: string
  /** Huella de la bolsa que salió. `null`: salieron distintas con esta clave y no consta cuál es la del pedido. */
  bag: string | null
  at: number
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
  | { do: 'open'; order: PlacedOrder; bag: string | null }
  | { do: 'wait' }
  /** Hay un pedido con esa clave y no se sabe cuál: que lo vea en «Mis pedidos». */
  | { do: 'orders' }
  | { do: 'tell'; error: unknown }

/** Antes de mandar: ¿qué fue de lo pendiente? */
export async function resumeOrder(
  account: string,
  server: Pick<OrderServer, 'ask'>,
): Promise<Next> {
  const pending = readAttempt(account)
  if (!pending) return { do: 'send' }
  return resolve(account, pending, await server.ask(pending.key), false)
}

/** Manda la bolsa. `send`: lo de antes ya terminó y hay que empezar de nuevo, con otra clave. */
export async function sendOrder(account: string, bag: string, server: OrderServer): Promise<Next> {
  const before = readAttempt(account)
  const sent: Attempt = {
    key: before?.key ?? crypto.randomUUID(),
    bag: !before || before.bag === bag ? bag : null,
    at: Date.now(),
  }
  // Antes de la petición: la página se puede cerrar con ella en camino.
  write(account, sent)
  const answer = await server.post(sent.key)
  switch (answer.is) {
    case 'created': {
      // Lo mismo mandado otra vez devuelve el pedido de antes, que pudo terminar.
      const closed = before !== null && (await server.isClosed(answer.order)) === true
      forgetAttempt(account)
      return closed ? { do: 'send' } : { do: 'open', order: answer.order, bag }
    }
    case 'rejected':
      write(account, before)
      return { do: 'tell', error: answer.error }
    case 'conflict': {
      const existing = before ?? sent
      write(account, existing)
      return resolve(account, existing, await server.ask(existing.key), true)
    }
    case 'lost':
      return { do: 'wait' }
  }
}

/** `exists`: el servidor ya dijo que esa clave creó un pedido. */
function resolve(account: string, attempt: Attempt, found: Found, exists: boolean): Next {
  switch (found.is) {
    case 'order':
      if (found.closed === null) return { do: 'wait' }
      forgetAttempt(account)
      return found.closed ? { do: 'send' } : { do: 'open', order: found.order, bag: attempt.bag }
    case 'no-record':
      return exists ? { do: 'orders' } : { do: 'send' }
    case 'unreachable':
      return { do: 'wait' }
  }
}

/**
 * Se guarda la clave, la huella y la hora: nada de la persona ni de lo que pidió. Dura media hora, que alcanza para «se
 * cortó la señal, recargué y volví a confirmar»; el servidor recuerda la clave siete días (0250).
 */
const DURA_MS = 30 * 60_000
const CLAVE = 'tindivo-pedido-pendiente'
/** Solo si el navegador no deja guardar. */
const memoria = new Map<string, Attempt>()

const vigente = (a: Attempt | undefined): a is Attempt => {
  const edad = Date.now() - (a?.at ?? Number.NaN)
  return typeof a?.key === 'string' && edad >= 0 && edad < DURA_MS
}

function guardados(): Record<string, Attempt> {
  try {
    return JSON.parse(localStorage.getItem(CLAVE) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

export function readAttempt(account: string): Attempt | null {
  return [memoria.get(account), guardados()[account]].find(vigente) ?? null
}

/** Con cada cambio se borran también los vencidos. */
function write(account: string, attempt: Attempt | null): void {
  const { [account]: _, ...otros } = guardados()
  const quedan = Object.entries(attempt ? { ...otros, [account]: attempt } : otros).filter(
    ([, a]) => vigente(a),
  )
  memoria.delete(account)
  try {
    if (quedan.length) localStorage.setItem(CLAVE, JSON.stringify(Object.fromEntries(quedan)))
    else localStorage.removeItem(CLAVE)
  } catch {
    if (attempt) memoria.set(account, attempt)
  }
}

/** Ya consta qué pasó, la persona fue a mirar sus pedidos, salió o borró su cuenta. */
export function forgetAttempt(account: string): void {
  write(account, null)
}

/** Al abrir la app: quita del aparato lo que ya venció. */
export function dropExpiredAttempts(): void {
  for (const [account, attempt] of Object.entries(guardados())) {
    if (!vigente(attempt)) forgetAttempt(account)
  }
}
