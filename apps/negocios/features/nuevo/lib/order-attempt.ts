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
 * | Lo mismo que varios                       | Con la del que entró   | Con la del último envío. Si por una no contesta,|
 * |                                           |                        | con esa; si por dos o más, no se envía          |
 * | Otros datos, y consta que el único que    | Se dice                | Se pregunta si es el mismo o es otro. Si no     |
 * | puede ser este es de este cliente         |                        | contesta: en su formulario, con su clave y queda|
 * |                                           |                        | un recordatorio; en otro, se avisa              |
 * | Otros datos, en cualquier otro caso       | Se dice                | Se avisa, y sale con una clave nueva. Se repite |
 * |                                           |                        | una vez por datos: si puede ser de este cliente,|
 * |                                           |                        | siempre; si no se sabe de quién es, 6 minutos   |
 *
 * Con la clave de un envío que no consta que sea de este cliente nunca sale otro pedido: aquel se perdería sin que nadie
 * lo dijera. Antes un aviso de más.
 *
 * «No consta» no es «no entró»: la petición puede seguir en camino. Por eso lo que contesta la cajera decide la clave:
 *
 * - «Es el mismo»: la MISMA clave con los datos nuevos. El servidor crea con ella uno solo: si el viejo llega después
 *   recibe un conflicto, y si llega antes lo recibe el corregido, y se dice.
 * - «Es otro»: una clave NUEVA. El viejo conserva la suya, y si llega tarde son dos pedidos porque eran dos.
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
/** Antes de este rato, por uno ya avisado se consulta siempre. */
const RECENT_MS = 24 * 60 * 60_000
/**
 * Lo que una petición suele poder seguir en camino: los 15 s del navegador y los 5 minutos que una función sigue en marcha
 * si nadie fija otra cosa. No es una garantía: el servidor no mira cuándo salió, solo que la sesión siga vigente.
 */
const SETTLED_MS = 6 * 60_000

/**
 * `sending`: salió y no volvió respuesta. `unsure`: volvió un fallo que no dice si entró. `asked`: ya se avisó a la
 * cajera, o el servidor no llegó a mirarlo (401): no se vuelve a avisar, pero se sigue consultando por si entró.
 */
type State = 'sending' | 'unsure' | 'asked'

/** El panel anterior lee esto mismo y no conoce `turn` ni `over`: las dos versiones pueden estar abiertas a la vez. */
interface Stored {
  /** Epoch ms del primer envío. */
  at: number
  /** Huellas de los datos que han viajado con esta clave. Vacío: es un recordatorio, su clave no viajó nunca. */
  sums: string[]
  state: State
  /** Con esta clave viajaron pedidos que quizá eran distintos: que uno entre no dice nada de los demás. */
  mixed?: true
  /** El orden de su último envío entre todos los pendientes. No es una hora: el reloj puede saltar. */
  turn?: number
  /** Ya se avisó y no va a entrar (`isClosed`): no se consulta más. Conserva su clave. */
  over?: true
  /** El servidor rechazó su único envío sin mirarlo (401): no pudo entrar. */
  refused?: true
  /** Después se rechazó otro que puede ser del mismo cliente: «tu envío anterior no entró» ya no dice cuál. */
  unclear?: true
}

export interface Attempt {
  key: string
  /** Epoch ms del primer envío con esta clave. */
  at: number
  /** Cuál de los envíos con esta clave es (`Stored.turn`). */
  turn: number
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
  /** La cajera ya dijo que es el mismo pedido que viajó antes con esta clave. */
  isSameOrder: boolean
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

/** Lo que contestó la cajera a `changed`: `isSameOrder`, es aquel pedido corregido. */
export interface Answer extends Question {
  isSameOrder: boolean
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
   * - `changed`: el anterior no consta y los datos cambiaron. No sale nada hasta que la cajera diga si es el mismo
   *   pedido (`FormMemory.answer`).
   */
  stop: 'doubt' | 'registered' | 'unreachable' | 'changed'
  question: Question | null
  /**
   * Se llama al enseñar el aviso, y no antes: si la cajera ya salió, nadie lo leyó y hay que decirlo en el siguiente
   * pedido. Devuelve el recordatorio que deja, si deja alguno.
   */
  shown: () => Reminder | null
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
/** Como se comparan nombres y referencias: sin mayúsculas, tildes ni espacios de más. */
const plain = (text = '') =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
/** Un dato vacío no coincide con otro vacío. */
const isEqual = (a?: string, b?: string) => plain(a) !== '' && plain(a) === plain(b)
/** Dos de tres: hay varias Marías en el pueblo, y un mismo celular pide para casas distintas. */
const isSameCustomer = (a: Body, b: Body) =>
  [
    isEqual(a.customerPhone, b.customerPhone),
    isEqual(a.customerName, b.customerName),
    isEqual(a.deliveryReference, b.deliveryReference),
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
  /** Los datos ante los que ya se avisó de este pendiente: con los mismos no se repite. */
  warned?: Body[]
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

/** Cambia lo guardado de una clave tal como está ahora. Si otra pestaña ya la soltó, no la revive. */
function patch(
  account: string | null,
  key: string,
  change: Partial<Stored>,
  more?: Partial<Local>,
): void {
  const now = pendingOf(account).get(key)
  if (now && !now.gone) save(account, key, { ...now.stored, ...change }, more)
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

/** Con esa clave viajó algo que esta pestaña no recuerda: se recargó, o salió desde otra. No se sabe de qué cliente era. */
const isUnknown = ({ bodies, stored }: Pending) => bodies.length < stored.sums.length

/** ¿Consta que con esa clave solo viajaron datos de este cliente? Para preguntar y para reutilizarla. */
const isSurelyOf = (p: Pending, body: Body) =>
  !isUnknown(p) &&
  !p.stored.mixed &&
  p.bodies.length > 0 &&
  p.bodies.every((b) => isSameCustomer(b, body))

/** ¿Viajó algo que puede ser de este cliente? Basta el celular, porque solo sirve para avisar. */
const mayBeOf = ({ bodies }: Pending, body: Body) =>
  bodies.some((b) => isSameCustomer(b, body) || isEqual(b.customerPhone, body.customerPhone))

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
  /** Lo que acaba de contestar a `changed`. Con «Es otro», aquel envío ya no es el de este formulario (`previous`). */
  answer?: Answer | null
  /** Lo último que envió, si el servidor lo rechazó. Corregirlo no es otro pedido: si dijo «Es el mismo», vale. */
  rejected?: Attempt | null
}

/** Cuándo contestó el servidor por primera vez que un envío no consta, con el reloj de la pestaña: ese no salta. */
const notFoundAt = new Map<string, number>()

/** ¿Pasó ya lo que puede seguir en camino desde la primera vez que no constó? Si vuelve a salir, se empieza otra vez. */
function isSettled(name: string, { turn }: Stored): boolean {
  const sent = `${name}|${turn}`
  const now = performance.now()
  const first = notFoundAt.get(sent) ?? now
  notFoundAt.set(sent, first)
  return now - first >= SETTLED_MS
}

/**
 * ¿Consta ya que un pendiente avisado no va a entrar? La edad sola no basta: con la hora adelantada, uno que sigue en
 * camino parecería viejo.
 */
function isClosed(name: string, stored: Stored, said: ServerSays): boolean {
  if (said === 'notice') return true
  return said === 'not_found' && isSettled(name, stored) && Date.now() - stored.at >= RECENT_MS
}

const isWarned = ({ warned }: Pending, body: Body) => warned?.some((b) => isSame(b, body)) === true

/**
 * ¿Hay que avisar de un pendiente que no consta? La primera vez, siempre. Después, si puede ser este pedido corregido: es
 * de este cliente, o no se sabe de quién es y aún puede llegar. Una vez por datos.
 */
function isToWarn(name: string, p: Pending, body: Body, said: ServerSays): boolean {
  if (isWarned(p, body)) return false
  if (p.stored.state !== 'asked') return true
  if (p.stored.refused || said === 'notice') return false
  return mayBeOf(p, body) || (said === 'not_found' && isUnknown(p) && !isSettled(name, p.stored))
}

/** Se avisó de este pendiente ante `body`. */
function warn(account: string | null, key: string, { warned = [] }: Pending, body: Body) {
  patch(account, key, { state: 'asked' }, { warned: [...warned, body] })
}

/** El del último envío. Las entradas del panel anterior no llevan orden: entre ellas, la más nueva. */
const latest = (list: [string, Pending][]) =>
  [...list].sort(
    ([, a], [, b]) => (b.stored.turn ?? 0) - (a.stored.turn ?? 0) || b.stored.at - a.stored.at,
  )[0]

const nextTurn = (account: string | null) =>
  1 + Math.max(0, ...[...pendingOf(account).values()].map((p) => p.stored.turn ?? 0))

/**
 * Empieza un envío y deja su clave guardada ANTES de que salga, o dice por qué no se envía. `ask` pregunta al servidor por
 * una clave: solo se llama si hay algo pendiente que lo necesita, y todas a la vez. Lo que lance se deja pasar: no se
 * envió nada.
 */
export async function beginAttempt(
  account: string | null,
  body: Body,
  form: FormMemory,
  ask: AskServer,
): Promise<Attempt | Stop> {
  const { previous, told, asked, rejected } = form
  const answer =
    form.answer?.account === account && isSame(form.answer.body, body) ? form.answer : null
  if (answer) {
    const p = pendingOf(account).get(answer.key)
    if (!answer.isSameOrder) {
      if (p) warn(account, answer.key, p, body)
    } else if (!p || p.gone || isSurelyOf(p, body)) {
      const own = previous?.key === answer.key ? previous : null
      return reuse(account, answer.key, body, own, undefined, true)
    }
    // Si otra pestaña usó esa clave mientras ella contestaba, ya no se sabe qué lleva: se avisa abajo.
  }
  const pending = pendingOf(account)
  /** El envío sin respuesta de este formulario. */
  const own = previous ? pending.get(previous.key) : undefined
  if (previous && own && match(previous.key, own, body) === 'yes') {
    return reuse(account, previous.key, body, previous)
  }

  /** Lo mismo que otro envío pendiente: puede ser su reintento. */
  const same = [...pending].filter(([k, p]) => k !== previous?.key && match(k, p, body) !== 'no')
  const answered = ([key, p]: [string, Pending]) =>
    (asked?.key === key && asked.account === account && isSame(asked.body, body)) ||
    (p.asked !== undefined && isSame(p.asked, body))
  const isSure = (one: [string, Pending]) => match(one[0], one[1], body) === 'yes' || answered(one)
  if (!own && same.length === 1 && same[0] && isSure(same[0])) {
    return reuse(account, same[0][0], body)
  }

  /** Los de otros pedidos, también los ya avisados: pudieron entrar después. */
  const others = [...pending].filter(
    ([k, p]) =>
      k !== previous?.key &&
      match(k, p, body) === 'no' &&
      !p.gone &&
      !p.stored.over &&
      (!isInFlight(p.stored) || mayBeOf(p, body)) &&
      !(told?.key === k && isSame(told.body, body)),
  )
  const old = oldKey(account)
  const oldName = old && !pending.has(old.key) ? nameOf(account, old.key) : null
  const saidOld = oldName ? oldAsked.get(oldName) : undefined
  /** La clave del panel anterior podría ser de cualquier pedido: se pregunta una vez por cliente, aunque se corrija. */
  const isOldAnswered = saidOld !== undefined && isSameCustomer(saidOld, body)

  const toAsk = [...same, ...others].filter(([, p]) => p.stored.sums.length > 0).map(([k]) => k)
  if (previous && own) toAsk.push(previous.key)
  if (old && oldName && !isOldAnswered) toAsk.push(old.key)
  // Sin nada que preguntar no se espera: la clave queda guardada en el mismo toque.
  const says = new Map(
    toAsk.length > 0 ? await Promise.all(toAsk.map(async (k) => [k, await ask(k)] as const)) : [],
  )

  // El plazo cuenta desde la primera vez que no consta, se avise entonces o no.
  for (const [k, p] of pending) {
    if (says.get(k) === 'not_found') isSettled(nameOf(account, k), p.stored)
  }

  const isMixed = (p: Pending) => p.stored.mixed === true
  // Un pedido que entró y se canceló está resuelto: lo que venga es nuevo. Si con esa clave viajaron varios, falta decirlo.
  for (const [k, p] of pending) {
    if (says.get(k) === 'cancelled' && !isMixed(p)) releaseAttempt(account, k)
  }

  /** El primero en decirse: el de este formulario entró. */
  const saidOwn = previous && own ? says.get(previous.key) : undefined
  if (previous && own && saidOwn === 'created') {
    return {
      stop: 'registered',
      question: null,
      shown: () => {
        for (const [k, p] of others) {
          if (says.get(k) === 'created' && !isMixed(p)) releaseAttempt(account, k)
        }
        return settle(account, previous.key, body, own.stored)
      },
    }
  }

  const saysOld = old && oldName ? says.get(old.key) : undefined
  /**
   * Qué fue de los demás, en un solo aviso, o `null` si no hay nada que decir. Pasa por aquí todo lo que no sea repetir los
   * mismos datos. `except`: la clave con la que va a salir este.
   */
  const notice = (except?: string): Stop | null => {
    const rest = [...same, ...others]
    if (previous && own) rest.push([previous.key, own])
    let isDoubt = false
    let isRegistered = false
    const effects: (() => void)[] = []
    for (const [k, p] of rest) {
      if (k === except) continue
      const said = says.get(k)
      if (said === undefined) {
        // Un recordatorio: su clave no viajó, y dicho una vez ya cumplió.
        isDoubt = true
        effects.push(() => releaseAttempt(account, k))
      } else if (said === 'created' || said === 'cancelled') {
        if (isMixed(p)) isDoubt = true
        else if (said === 'created') isRegistered = true
        effects.push(() => releaseAttempt(account, k))
      } else if (isToWarn(nameOf(account, k), p, body, said)) {
        isDoubt = true
        effects.push(() => warn(account, k, p, body))
      } else if (isClosed(nameOf(account, k), p.stored, said)) {
        patch(account, k, { over: true })
      }
    }
    if (old && oldName) {
      if (saysOld === 'cancelled') releaseAttempt(account, old.key)
      else if (!isOldAnswered && saysOld !== 'created' && (isDoubt || !isRegistered)) {
        isDoubt = true
        effects.push(() => oldAsked.set(oldName, body))
      }
    }
    if (!isDoubt && !isRegistered) return null
    return {
      stop: isDoubt ? 'doubt' : 'registered',
      question: null,
      shown: () => {
        for (const effect of effects) effect()
        return null
      },
    }
  }

  // 1. Con una clave que ya viajó: la de lo mismo, o la de este formulario si es seguro corregir con ella.
  const isSilent = (said?: ServerSays) => said === 'unreachable' || said === 'unsupported'
  /** Ya dijo que es el mismo, y solo corrige lo que el servidor rechazó. */
  const isSameOrder =
    rejected?.isSameOrder === true &&
    rejected.key === previous?.key &&
    isSameCustomer(rejected.body, body)
  const usable = [...same]
  // Sin respuesta, el envío mismo dirá si aquel entró, y queda un recordatorio. Con un 401 no pudo entrar.
  if (previous && own?.bodies.every((b) => isSameCustomer(b, body))) {
    const isRefused = own.stored.refused && saidOwn === 'not_found'
    if (isSilent(saidOwn) || isRefused || (isSameOrder && saidOwn === 'not_found')) {
      usable.push([previous.key, own])
    }
  }
  const created = latest(same.filter(([k]) => says.get(k) === 'created'))
  // El envío dirá si es el mismo: lo repite, o responde conflicto.
  if (created) return reuse(account, created[0], body)
  const silent = usable.filter(([k]) => isSilent(says.get(k)))
  const isOldApi = [...says.values()].includes('unsupported')
  // Con dos sin respuesta, elegir una es arriesgarse a que hubiera entrado la otra. La API anterior no contestará nunca.
  if (silent.length > 1 && !isOldApi) {
    return { stop: 'unreachable', question: null, shown: () => null }
  }
  // Si por una no contesta, esa pudo entrar. Si ninguna consta, la última en salir es la que puede seguir en camino.
  const left = usable.filter(([k]) => says.get(k) !== 'cancelled')
  const chosen = latest(silent.length > 0 ? silent : left)
  if (chosen) {
    const [key] = chosen
    const isOwn = key === previous?.key
    // De la API anterior no se sabrá cuál es: se avisa aunque una sea idéntica.
    if (isOwn || (silent.length > 1 ? answered(chosen) : isSure(chosen))) {
      const first = own ? notice(key) : null
      return (
        first ?? reuse(account, key, body, isOwn ? previous : null, undefined, isOwn && isSameOrder)
      )
    }
    return {
      stop: 'doubt',
      question: { account, key, body },
      shown: () => {
        patch(account, key, {}, { asked: body })
        return null
      },
    }
  }

  // 2. ¿Es aquel, corregido? Se pregunta por uno solo, y si consta que es de este cliente: la cajera contesta por el pedido
  // que tiene en la cabeza, y con la clave de otro ese otro se perdería sin que nadie lo dijera. Si no, se avisa.
  const candidates = [...pendingOf(account)].filter(
    ([k, p]) =>
      !p.gone &&
      !p.stored.over &&
      !(told?.key === k && isSame(told.body, body)) &&
      (mayBeOf(p, body) || isUnknown(p) || p.stored.sums.length === 0),
  )
  const [only] = candidates
  if (
    only &&
    candidates.length === 1 &&
    (!oldName || isOldAnswered) &&
    says.get(only[0]) === 'not_found' &&
    isSurelyOf(only[1], body) &&
    !only[1].stored.refused &&
    !only[1].stored.unclear &&
    !isInFlight(only[1].stored) &&
    !isWarned(only[1], body)
  ) {
    return { stop: 'changed', question: { account, key: only[0], body }, shown: () => null }
  }

  // 3. Es otro pedido.
  const first = notice()
  if (first) return first
  if (old && oldName && saysOld !== 'cancelled') return reuse(account, old.key, body, null, old.at)

  const key = crypto.randomUUID()
  const at = Date.now()
  const sums = [fingerprint(key, body)]
  const turn = nextTurn(account)
  const stored: Stored = { at, sums, state: 'sending', turn }
  save(account, key, stored, { bodies: [body], born: true })
  return {
    key,
    at,
    turn,
    isRetry: false,
    isFromOtherForm: false,
    isOld: false,
    mayBeOther: false,
    wasMixed: false,
    isSameOrder: false,
    body,
    bodyAt: at,
  }
}

/**
 * Sale con una clave que ya viajó. `own`: la de este mismo formulario. `oldAt`: es la del panel anterior. `isSameOrder`: la
 * cajera dijo que es aquel pedido corregido, así que con ella no viaja otro.
 */
function reuse(
  account: string | null,
  key: string,
  body: Body,
  own: Attempt | null = null,
  oldAt?: number,
  isSameOrder = false,
): Attempt {
  const before = pendingOf(account).get(key)
  // Con un 401 lo anterior no pudo entrar: es como si con esta clave no hubiera viajado nada. Si se recordara, volver a
  // escribirlo se llevaría la clave de este.
  const isFresh = before?.stored.refused === true
  const bodies = isFresh ? [] : (before?.bodies ?? [])
  const isNewBody = !bodies.some((b) => isSame(b, body))
  const mayBeOther = isNewBody && !isSameOrder && !isFresh
  const at = before?.stored.at ?? own?.at ?? oldAt ?? Date.now()
  const sums = new Set(isFresh ? [] : before?.stored.sums).add(fingerprint(key, body))
  const turn = nextTurn(account)
  const wasMixed = oldAt !== undefined || before?.stored.mixed === true || own?.wasMixed === true
  save(
    account,
    key,
    {
      at,
      sums: [...sums],
      state: before?.stored.state ?? 'unsure',
      turn,
      ...(wasMixed || mayBeOther ? { mixed: true } : {}),
    },
    {
      bodies: isNewBody ? [...bodies, body] : bodies,
      asked: undefined,
      warned: undefined,
    },
  )
  // Este formulario acaba de enviar estos mismos datos: es su reintento, por antigua que sea la clave.
  const again = own && isSame(own.body, body) ? own : null
  const sentAt = again?.bodyAt
  return {
    key,
    at,
    turn,
    isRetry: true,
    isFromOtherForm: own?.isFromOtherForm ?? true,
    isOld: Date.now() - (sentAt ?? at) >= RETRY_WINDOW_MS,
    mayBeOther,
    wasMixed,
    isSameOrder: isSameOrder || again?.isSameOrder === true,
    body,
    bodyAt: sentAt ?? Date.now(),
  }
}

/** El servidor no dijo si entró: la clave se conserva. */
export function keepAttempt(account: string | null, { key }: Attempt): void {
  patch(account, key, { state: 'unsure' })
}

/**
 * El servidor lo rechazó. En un reintento no dice nada del envío que se perdió: la clave se conserva. Si era el único, se
 * suelta, salvo con un 401 (`isUnauthorized`): la cajera vuelve a entrar y sigue con el mismo pedido (DA-33). Si contesta
 * tarde y ya salió otro con su clave, de aquel no dice nada.
 */
export function rejectAttempt(
  account: string | null,
  attempt: Attempt,
  isUnauthorized: boolean,
): void {
  const { key, turn, body, isRetry } = attempt
  if (!isRetry && pendingOf(account).get(key)?.stored.turn === turn) {
    if (isUnauthorized) patch(account, key, { state: 'asked', refused: true })
    else releaseAttempt(account, key)
  }
  for (const [k, p] of pendingOf(account)) {
    if (k !== key && (mayBeOf(p, body) || isUnknown(p))) patch(account, k, { unclear: true })
  }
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
