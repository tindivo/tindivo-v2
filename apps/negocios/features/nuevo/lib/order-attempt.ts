import type { ManualOrderAttemptState } from '@tindivo/contracts'

/**
 * La `Idempotency-Key` de un pedido manual mientras no se sabe si entró (CLI-6, CAX-D-006).
 *
 * Vive en `localStorage`, así que sobrevive a cerrar la pestaña. Cada envío es SU entrada, con la cuenta y la clave en el
 * nombre: otra cuenta no la ve, y dos pestañas de la misma cuenta no se la pisan ni la borran. Se suelta solo cuando el
 * servidor da una respuesta definitiva, nunca por la edad: el reloj del equipo puede saltar (CAX-DE-003).
 *
 * **Una intención, un pedido.** El servidor guarda la clave en la misma operación que crea el pedido, así que una clave
 * nunca crea dos. Sin nada pendiente no se pregunta nada. Con algo pendiente:
 *
 * | Lo que se envía                           | Entró                  | No consta                                       |
 * |-------------------------------------------|------------------------|-------------------------------------------------|
 * | Lo mismo que un pendiente                 | Con su clave           | Con su clave (ni se consulta: lo dice el envío) |
 * | Lo mismo, quizá con otro celular          | Con su clave           | Se avisa; después, con su clave                 |
 * | Lo mismo que varios                       | Con la del que entró   | Con la única que no se sabe; si son más, espera |
 * | Otros datos, en el formulario del envío   | Se dice y no se envía  | Con su clave, y queda un recordatorio           |
 * | Otro pedido, desde otro formulario        | Se dice y se suelta    | Se avisa una vez; conserva su clave             |
 *
 * «No consta» no es «no entró»: la petición puede seguir en camino. Por eso una corrección lleva la misma clave.
 *
 * No se guardan los datos del pedido: solo una huella de 32 bits, que sirve para reconocer que se volvió a escribir el
 * mismo. No es un cifrado: quien conozca casi todo el pedido puede comprobar con ella una suposición sobre el resto. Por
 * eso el celular queda fuera: son pocos números y se sacaría probándolos.
 */
const PREFIX = 'tindivo:new-order-attempt'

/** Pasado este rato desde el primer envío sin confirmar, ya no se puede suponer que el siguiente es su reintento. */
const RETRY_WINDOW_MS = 10 * 60_000
/** Más que el plazo de una petición (15 s): antes, puede ser otra pestaña que aún espera su respuesta. */
const IN_FLIGHT_MS = 20_000

/**
 * `sending`: salió y no volvió respuesta. `unsure`: volvió un fallo que no dice si entró. `asked`: ya se avisó a la
 * cajera, o el servidor no llegó a mirarlo (401); se conserva la clave, y no se pregunta por él ante un pedido distinto.
 */
type State = 'sending' | 'unsure' | 'asked'

/** La forma no cambia respecto del panel anterior: las dos versiones pueden estar abiertas a la vez. */
interface Stored {
  /** Epoch ms del primer envío. */
  at: number
  /** Huellas de los datos que han viajado con esta clave. Vacío: es un recordatorio, su clave no viajó nunca. */
  sums: string[]
  state: State
  /** Con esta clave viajaron pedidos que quizá eran distintos: que uno entre no dice nada de los demás. */
  mixed?: true
}

export interface Attempt {
  key: string
  /** Epoch ms del primer envío con esta clave. */
  at: number
  /** Hay un envío anterior con esta clave del que no se sabe si entró. */
  isRetry: boolean
  /** La clave la empezó OTRO formulario: con los mismos datos, puede ser su reintento o un segundo pedido igual. */
  isFromOtherForm: boolean
  /** Ese envío es de hace rato: si el servidor lo repite, hay que decirlo en vez de darlo por nuevo. */
  isOld: boolean
  /** La clave salió antes con otros datos, o quizá con otros: si con ella se crea este, de aquel sigue sin saberse. */
  mayBeOther: boolean
  /** Ya antes de este envío la clave había llevado pedidos quizá distintos, o no se sabe qué llevó (la versión anterior). */
  wasMixed: boolean
  body: Body
  /** Desde cuándo este formulario envía estos mismos datos. */
  bodyAt: number
}

/** Un recordatorio que nació de este formulario, y los datos con que nació (`settleAttempt`). */
export interface Reminder {
  key: string
  body: Body
}

/** Un envío que quizá es este mismo pedido, por el que ya se preguntó a la cajera, y los datos con que se preguntó. */
export interface Question extends Reminder {
  account: string | null
}

/**
 * Lo que contesta el servidor por una clave. `unreachable`: no contestó o no pudo leerlo. `unsupported`: es la API
 * anterior, que no conoce la consulta: con ella la clave es lo único que protege.
 */
export type ServerSays = ManualOrderAttemptState | 'cancelled' | 'unreachable' | 'unsupported'
export type AskServer = (key: string) => Promise<ServerSays>

/** No se envía, y qué se dice. */
export interface Stop {
  /**
   * - `doubt`: hay un envío anterior del que no se sabe. Si la cajera sigue, el siguiente toque sale.
   * - `registered`: el anterior entró. El siguiente toque es otro pedido.
   * - `unreachable`: es el mismo que varios pendientes y no se sabe cuál entró. Tocar otra vez vuelve a consultar.
   */
  stop: 'doubt' | 'registered' | 'unreachable'
  question: Question | null
  told: Reminder | null
}

interface Body {
  customerName?: string
  customerPhone?: string
  deliveryReference?: string
}

const nameOf = (account: string | null, key: string) => `${PREFIX}:${account}:${key}`

/** FNV-1a de 32 bits, con la clave delante: la misma dirección en dos pedidos no da la misma huella. */
function fingerprint(key: string, body: unknown): string {
  let hash = 0x811c9dc5
  const text = JSON.stringify(body, (name, v) => (name === 'customerPhone' ? undefined : v))
  for (const char of key + text) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

const isSame = (a: Body, b: Body) => JSON.stringify(a) === JSON.stringify(b)
/**
 * Dos de tres: hay varias Marías en el pueblo, y un mismo celular pide para casas distintas. Solo decide si se avisa ANTES
 * de enviar otros datos desde el mismo formulario; si se equivoca, queda un recordatorio o la cajera ya dijo que es otro.
 */
const isSameCustomer = (a: Body, b: Body) =>
  [
    a.customerPhone === b.customerPhone,
    a.customerName === b.customerName,
    a.deliveryReference === b.deliveryReference,
  ].filter(Boolean).length >= 2

/**
 * Lo que esta pestaña sabe de una clave, por si otra la suelta o el navegador no deja guardar. Sin plazo: se va cuando el
 * servidor contesta aquí por ella.
 */
interface Local {
  stored: Stored
  /** `false`: el último cambio no se pudo guardar, y vale este. */
  saved: boolean
  /** Lo que envió con ella, celular incluido: solo en memoria. */
  bodies: Body[]
  /** Nació aquí: si no viajó nada más, consta todo lo que llevó. */
  born: boolean
  /** Los datos con que ya se preguntó a la cajera si es el mismo pedido. */
  asked?: Body
}
const local = new Map<string, Local>()

interface Pending extends Omit<Local, 'saved'> {
  /** Otra pestaña ya la resolvió: solo importa si se vuelve a escribir lo mismo. */
  gone: boolean
}

/** Sin almacenamiento (modo privado, lleno) la clave vive mientras viva la pestaña: se envía igual. */
function save(account: string | null, key: string, stored: Stored, more: Partial<Local> = {}) {
  const name = nameOf(account, key)
  const before = local.get(name)
  let saved = true
  try {
    localStorage.setItem(name, JSON.stringify(stored))
  } catch {
    saved = false
  }
  if (before || !saved || Object.keys(more).length > 0) {
    local.set(name, { bodies: [], born: false, ...before, ...more, stored, saved })
  }
}

/** Los envíos sin confirmar de esta cuenta: los guardados y los que recuerda esta pestaña. */
function pendingOf(account: string | null): Map<string, Pending> {
  const found = new Map<string, Pending>()
  const prefix = nameOf(account, '')
  try {
    for (const name of Object.keys(localStorage).filter((n) => n.startsWith(prefix))) {
      const stored = parse(localStorage.getItem(name))
      if (stored)
        found.set(name.slice(prefix.length), { bodies: [], born: false, stored, gone: false })
      else localStorage.removeItem(name)
    }
  } catch {
    // sin almacenamiento queda lo de esta pestaña
  }
  for (const [name, { saved, ...mine }] of local) {
    if (!name.startsWith(prefix)) continue
    const key = name.slice(prefix.length)
    const disk = found.get(key)
    found.set(key, {
      ...mine,
      stored: (saved && disk?.stored) || mine.stored,
      gone: saved && !disk,
    })
  }
  return found
}

function parse(raw: string | null): Stored | null {
  try {
    const stored = JSON.parse(raw ?? 'null') as Stored | null
    return stored && Array.isArray(stored.sums) && Number.isFinite(stored.at) ? stored : null
  } catch {
    return null
  }
}

/** ¿`body` es lo que viajó con esa clave? `maybe`: coincide todo, y no consta con qué celular salió. */
function match(key: string, { bodies, born, stored }: Pending, body: Body): 'yes' | 'maybe' | 'no' {
  if (bodies.some((b) => isSame(b, body))) return 'yes'
  if (!stored.sums.includes(fingerprint(key, body))) return 'no'
  return born && !stored.mixed ? 'no' : 'maybe'
}

/** Con la hora movida no se puede saber: cuenta como que ya no está en camino. */
function isInFlight({ state, at }: Stored): boolean {
  const age = Date.now() - at
  return state === 'sending' && age >= 0 && age < IN_FLIGHT_MS
}

/**
 * Donde guardaba su clave la versión anterior del panel: una sola por pestaña, sin cuenta ni datos. La primera es la de
 * producción (`66658c34`); la segunda, `clave|hora`, solo estuvo en ramas de prueba.
 */
const OLD_STORAGE = ['tindivo:new-order-key', 'tindivo:new-order-attempt']
/** Marca de que esta cuenta ya resolvió esa clave. No se borra de su sitio: puede ser de otra cuenta que vuelva. */
const oldUsedName = (account: string | null, key: string) => `${PREFIX}-old-used:${account}:${key}`
const oldUsedInMemory = new Set<string>()
/** El cliente por el que esta pestaña ya preguntó si esa clave era su pedido, por cuenta y clave. */
const oldAsked = new Map<string, Body>()

/**
 * La clave que dejó la versión anterior, si esta cuenta aún no la resolvió (D-R2-1): aquel envío pudo entrar, y repetirlo
 * con otra clave lo duplicaría. No se sabe de qué pedido era: si entró y no es este, el servidor responde conflicto.
 */
function oldKey(account: string | null): { key: string; at: number } | null {
  try {
    for (const name of OLD_STORAGE) {
      const [key, at] = (sessionStorage.getItem(name) ?? '').split('|')
      if (!key) continue
      const used = oldUsedName(account, key)
      if (oldUsedInMemory.has(used) || sessionStorage.getItem(used)) continue
      // Sin hora, cuenta como de hace rato.
      return { key, at: Number(at) || Date.now() - RETRY_WINDOW_MS }
    }
  } catch {
    // sin almacenamiento tampoco lo tenía la versión anterior
  }
  return null
}

/** Lo que recuerda un formulario entre un toque y el siguiente. */
export interface FormMemory {
  /** Su envío sin confirmar. */
  previous: Attempt | null
  /** El recordatorio que acaba de dejar junto con un aviso que ya pide mirar Pedidos: con los mismos datos no se repite. */
  told: Reminder | null
  /** La pregunta que recibió: el siguiente toque la contesta. */
  asked: Question | null
}

/**
 * Empieza un envío y deja su clave guardada ANTES de que salga, o dice por qué no se envía. `ask` pregunta al servidor por
 * una clave: solo se llama si hay algo pendiente que lo necesita. Lo que lance se deja pasar: no se envió nada.
 */
export async function beginAttempt(
  account: string | null,
  body: Body,
  form: FormMemory,
  ask: AskServer,
): Promise<Attempt | Stop> {
  const { previous, told, asked } = form
  const doubt = (key: string): Stop => {
    const stored = pendingOf(account).get(key)?.stored
    if (stored) save(account, key, stored, { asked: body })
    return { stop: 'doubt', question: { account, key, body }, told: null }
  }

  // 1. Este formulario ya envió algo y no se sabe si entró.
  const own = previous && pendingOf(account).get(previous.key)
  if (previous && own) {
    if (match(previous.key, own, body) === 'yes')
      return reuse(account, previous.key, body, previous)
    const says = await ask(previous.key)
    if (says === 'created' || says === 'cancelled') {
      const reminder = settle(account, previous.key, body, own.stored)
      if (says === 'created') return { stop: 'registered', question: null, told: reminder }
    } else if (says !== 'notice') {
      if (own.bodies.some((b) => isSameCustomer(b, body))) {
        return reuse(account, previous.key, body, previous)
      }
      if (own.stored.state !== 'asked') {
        keepAttempt(account, previous.key, 'asked')
        return { stop: 'doubt', question: null, told: null }
      }
    }
  }

  // 2. Lo mismo que otro envío pendiente: puede ser su reintento.
  const same = [...pendingOf(account)].filter(([k, p]) => match(k, p, body) !== 'no')
  const answered = (key: string) =>
    (asked?.key === key && asked.account === account && isSame(asked.body, body)) ||
    same.some(([k, p]) => k === key && p.asked && isSame(p.asked, body))
  const isSure = ([k, p]: [string, Pending]) => match(k, p, body) === 'yes' || answered(k)
  const [first, ...others] = same
  if (first) {
    if (others.length === 0 && isSure(first)) return reuse(account, first[0], body)
    const says = await Promise.all(same.map(([k]) => ask(k)))
    const created = same.find((_, i) => says[i] === 'created')
    // El envío dirá si es el mismo: lo repite, o responde conflicto.
    if (created) return reuse(account, created[0], body)
    same.forEach(([k, p], i) => {
      if (says[i] === 'cancelled') settle(account, k, body, p.stored)
    })
    const left = same.filter((_, i) => says[i] !== 'cancelled')
    const unknown = same.filter((_, i) => says[i] === 'unreachable' || says[i] === 'unsupported')
    // Con dos sin respuesta, elegir una es arriesgarse a que hubiera entrado la otra. La API anterior no contestará nunca.
    if (unknown.length > 1 && !says.includes('unsupported')) {
      return { stop: 'unreachable', question: null, told: null }
    }
    const candidates = unknown.length > 0 ? unknown : left
    const chosen = candidates.find(isSure) ?? candidates[0]
    if (chosen) {
      // De la API anterior no se sabrá cuál es: se avisa aunque una sea idéntica.
      const sure = unknown.length > 1 ? answered(chosen[0]) : isSure(chosen)
      return sure ? reuse(account, chosen[0], body) : doubt(chosen[0])
    }
  }

  // 3. Otro pedido: antes, qué fue de los que nadie ha dicho.
  const untold = [...pendingOf(account)].filter(
    ([k, p]) =>
      !p.gone &&
      p.stored.state !== 'asked' &&
      !isInFlight(p.stored) &&
      !(told?.key === k && isSame(told.body, body)),
  )
  if (untold.length > 0) {
    const says = await Promise.all(
      untold.map(([k, p]) => (p.stored.sums.length > 0 ? ask(k) : 'reminder')),
    )
    let isDoubt = false
    untold.forEach(([k, p], i) => {
      if (says[i] === 'created' || says[i] === 'cancelled') {
        const reminder = settle(account, k, body, p.stored)
        if (!reminder) return
        // Se dice ahora: no hace falta que siga.
        releaseAttempt(account, reminder.key)
      } else if (says[i] === 'reminder') releaseAttempt(account, k)
      else keepAttempt(account, k, 'asked')
      isDoubt = true
    })
    if (isDoubt) return { stop: 'doubt', question: null, told: null }
    if (says.includes('created')) return { stop: 'registered', question: null, told: null }
  }

  // 4. La clave del panel anterior podría ser de cualquier pedido: se pregunta una vez por cliente, aunque se corrija.
  const old = oldKey(account)
  if (old && !pendingOf(account).has(old.key)) {
    const said = oldAsked.get(nameOf(account, old.key))
    const isAnswered = said && isSameCustomer(said, body)
    const says = isAnswered ? null : await ask(old.key)
    if (isAnswered || says === 'created') return reuse(account, old.key, body, null, old.at)
    if (says !== 'cancelled') {
      oldAsked.set(nameOf(account, old.key), body)
      return doubt(old.key)
    }
    releaseAttempt(account, old.key)
  }

  const key = crypto.randomUUID()
  const at = Date.now()
  const stored: Stored = { at, sums: [fingerprint(key, body)], state: 'sending' }
  save(account, key, stored, { bodies: [body], born: true })
  return {
    key,
    at,
    isRetry: false,
    isFromOtherForm: false,
    isOld: false,
    mayBeOther: false,
    wasMixed: false,
    body,
    bodyAt: at,
  }
}

/** Sale con una clave que ya viajó. `own`: la de este mismo formulario. `oldAt`: es la del panel anterior. */
function reuse(
  account: string | null,
  key: string,
  body: Body,
  own: Attempt | null = null,
  oldAt?: number,
): Attempt {
  const before = pendingOf(account).get(key)
  const bodies = before?.bodies ?? []
  const mayBeOther = !bodies.some((b) => isSame(b, body))
  const at = before?.stored.at ?? own?.at ?? oldAt ?? Date.now()
  const sums = new Set(before?.stored.sums).add(fingerprint(key, body))
  const wasMixed = oldAt !== undefined || before?.stored.mixed === true || own?.wasMixed === true
  save(
    account,
    key,
    {
      at,
      sums: [...sums],
      state: before?.stored.state ?? 'unsure',
      ...(wasMixed || mayBeOther ? { mixed: true } : {}),
    },
    { bodies: mayBeOther ? [...bodies, body] : bodies, asked: undefined },
  )
  // Este formulario acaba de enviar estos mismos datos: es su reintento, por antigua que sea la clave.
  const sentAt = own && isSame(own.body, body) ? own.bodyAt : undefined
  return {
    key,
    at,
    isRetry: true,
    isFromOtherForm: own?.isFromOtherForm ?? true,
    isOld: Date.now() - (sentAt ?? at) >= RETRY_WINDOW_MS,
    mayBeOther,
    wasMixed,
    body,
    bodyAt: sentAt ?? Date.now(),
  }
}

/** El servidor no dijo si entró (`unsure`), o ya se avisó o no llegó a mirarlo (`asked`): la clave se conserva. */
export function keepAttempt(
  account: string | null,
  key: string,
  state: Exclude<State, 'sending'>,
): void {
  const before = pendingOf(account).get(key)
  if (before && !before.gone) save(account, key, { ...before.stored, state })
}

/** Respuesta definitiva: este envío, y solo este, deja de estar pendiente. */
export function releaseAttempt(account: string | null, key: string): void {
  local.delete(nameOf(account, key))
  try {
    localStorage.removeItem(nameOf(account, key))
  } catch {
    // sin almacenamiento no había nada guardado
  }
  if (oldKey(account)?.key !== key) return
  const used = oldUsedName(account, key)
  oldUsedInMemory.add(used)
  try {
    sessionStorage.setItem(used, '1')
  } catch {
    // queda en memoria: vale hasta recargar
  }
}

/**
 * Consta que con esta clave entró uno. Si pudieron viajar varios, de los demás sigue sin saberse (D-R2-2): queda su
 * recordatorio con una clave propia, porque la suya ya no sirve. Va sin huella, que sería la misma que la del que entró:
 * el panel lo dirá una vez, antes del siguiente pedido.
 */
function settle(
  account: string | null,
  key: string,
  body: Body,
  { at, mixed }: { at: number; mixed?: boolean },
): Reminder | null {
  releaseAttempt(account, key)
  if (!mixed) return null
  const reminder = crypto.randomUUID()
  save(account, reminder, { at, sums: [], state: 'unsure' })
  return { key: reminder, body }
}

/**
 * Respuesta definitiva a un envío (ver `settle`).
 *
 * - `new`: ningún envío anterior con la clave había entrado. Este se creó ahora, o no se creó ninguno porque hay uno
 *   reciente del mismo cliente (`previousShortId`).
 * - `replayed`: el que entró es uno de los anteriores: este mismo o, con un 409 sin `previousShortId`, uno con otros datos.
 *   Hay duda solo si ya entonces habían viajado dos.
 */
export function settleAttempt(
  account: string | null,
  { key, at, body, wasMixed, mayBeOther }: Attempt,
  answer: 'new' | 'replayed',
): Reminder | null {
  return settle(account, key, body, { at, mixed: wasMixed || (answer === 'new' && mayBeOther) })
}
