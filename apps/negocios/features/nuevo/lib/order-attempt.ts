/**
 * La `Idempotency-Key` de un pedido manual mientras no se sabe si entró (CLI-6, CAX-D-006).
 *
 * Vive en `localStorage`, así que sobrevive a cerrar la pestaña. Cada envío es SU entrada, con la cuenta y la clave en el
 * nombre: otra cuenta no la ve, y dos pestañas de la misma cuenta no se la pisan ni la borran. Quien envía suelta solo
 * la suya, y solo cuando el servidor da una respuesta definitiva: cambiar de clave a ciegas es lo que duplicaba.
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
/** Lo que el servidor guarda la clave (0252): después ya no reconoce el envío. */
const KEPT_MS = 7 * 24 * 60 * 60_000

/**
 * `sending`: salió y no volvió respuesta. `unsure`: volvió un fallo que no dice si entró. `asked`: ya se avisó a la
 * cajera, o el servidor no llegó a mirarlo (401); se conserva la clave, pero no se vuelve a preguntar.
 */
type State = 'sending' | 'unsure' | 'asked'

interface Stored {
  /** Epoch ms del primer envío. */
  at: number
  /** Huellas de los datos que han viajado con esta clave: la cajera puede corregir y reenviar. */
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
  /** La clave salió antes con un pedido que quizá era otro: si con ella se crea este, de aquel sigue sin saberse. */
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

const nameOf = (account: string | null, key: string) => `${PREFIX}:${account}:${key}`

/**
 * FNV-1a de 32 bits, con la clave delante: la misma dirección en dos pedidos no da la misma huella. Sin el celular, dos
 * pedidos que solo difieren en él coinciden: por eso, desde otro formulario, se avisa antes de reutilizar la clave
 * (`beginAttempt`). Si la cajera sigue, y el primero entró, el servidor responde conflicto y no crea nada; si no entró, el
 * segundo se crea con ella y el recordatorio del primero se conserva (`mayBeOther`).
 */
function fingerprint(key: string, body: unknown): string {
  let hash = 0x811c9dc5
  const text = JSON.stringify(body, (name, v) => (name === 'customerPhone' ? undefined : v))
  for (const char of key + text) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

interface Body {
  customerName?: string
  customerPhone?: string
}

/** Lo que esta pestaña envió con cada clave, celular incluido: solo en memoria, para saber si es el mismo pedido. */
const sentHere = new Map<string, Body[]>()
const isSame = (a: Body, b: Body) => JSON.stringify(a) === JSON.stringify(b)
const isSameCustomer = (a: Body, b: Body) =>
  a.customerName === b.customerName || a.customerPhone === b.customerPhone

/**
 * Donde guardaba su clave la versión anterior del panel: una sola por pestaña, sin cuenta ni datos. La primera es la de
 * producción (`66658c34`); la segunda, `clave|hora`, solo estuvo en ramas de prueba.
 */
const OLD_STORAGE = ['tindivo:new-order-key', 'tindivo:new-order-attempt']
/** Marca de que esta cuenta ya resolvió esa clave. No se borra de su sitio: puede ser de otra cuenta que vuelva. */
const oldUsedName = (account: string | null, key: string) => `${PREFIX}-old-used:${account}:${key}`
const oldUsedInMemory = new Set<string>()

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

/** Por los que ya se preguntó y no se pudo anotar en disco: sin esto se preguntaría siempre y no se podría crear. */
const askedInMemory = new Set<string>()

/** Sin almacenamiento (modo privado, lleno) la clave solo vive mientras viva el formulario: se envía igual. */
function save(account: string | null, key: string, stored: Stored): void {
  try {
    localStorage.setItem(nameOf(account, key), JSON.stringify(stored))
    askedInMemory.delete(key)
  } catch {
    if (stored.state === 'asked') askedInMemory.add(key)
  }
}

/** Los envíos sin confirmar de esta cuenta. De paso borra los que el servidor ya olvidó y los ilegibles. */
function pendingOf(account: string | null): Map<string, Stored> {
  const found = new Map<string, Stored>()
  const prefix = nameOf(account, '')
  try {
    for (const name of Object.keys(localStorage).filter((n) => n.startsWith(prefix))) {
      const stored = parse(localStorage.getItem(name))
      if (stored && Date.now() - stored.at < KEPT_MS) found.set(name.slice(prefix.length), stored)
      else localStorage.removeItem(name)
    }
  } catch {
    // sin almacenamiento no hay nada pendiente que leer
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

/**
 * Empieza un envío y deja su clave guardada ANTES de que salga. `previous` es el envío sin confirmar de este mismo
 * formulario: es la misma intención aunque la cajera corrija los datos. En un formulario nuevo, los mismos datos que un
 * envío sin confirmar son su reintento.
 *
 * Devuelve `{ ask }` si no se envía y lo decide la cajera. Hay dos casos:
 *
 * - `null`: hay OTRO envío sin confirmar con otros datos, que puede ser este mismo pedido escrito distinto. Solo se
 *   pregunta una vez; ese envío conserva su clave.
 * - un recordatorio: la huella coincide con un envío de otro formulario y no consta que sea idéntico, porque el celular no
 *   está en ella (CAX-D-006). Se pregunta en cada formulario. `asked` es esa respuesta: si el mismo formulario insiste con
 *   los mismos datos, sale con la clave de aquel, que nunca crea dos.
 *
 * `told` es el recordatorio que acaba de dejar este formulario junto con un aviso que ya pide mirar Pedidos: con los
 * mismos datos no se pregunta otra vez. Queda para el siguiente pedido.
 */
export function beginAttempt(
  account: string | null,
  body: Body,
  previous: Attempt | null,
  told: Reminder | null = null,
  asked: Reminder | null = null,
): Attempt | { ask: Reminder | null } {
  const pending = pendingOf(account)
  let key = previous?.key
  let oldAt: number | undefined

  if (!key) {
    const matches = [...pending].filter(([k, s]) => s.sums.includes(fingerprint(k, body)))
    const isKnown = (k: string) => sentHere.get(k)?.some((s) => isSame(s, body)) === true
    // Entre varios que coinciden, primero el que consta que es este mismo.
    key = (matches.find(([k]) => isKnown(k)) ?? matches[0])?.[0]
    if (key && !isKnown(key) && !(asked?.key === key && isSame(asked.body, body))) {
      return { ask: { key, body } }
    }
  }

  if (!key) {
    const doubtful = [...pending].filter(
      ([k, s]) =>
        !askedInMemory.has(k) &&
        !(told?.key === k && isSame(told.body, body)) &&
        (s.state === 'unsure' || (s.state === 'sending' && Date.now() - s.at >= IN_FLIGHT_MS)),
    )
    for (const [k, s] of doubtful) save(account, k, { ...s, state: 'asked' })
    if (doubtful.length > 0) return { ask: null }
    const old = oldKey(account)
    if (old && !pending.has(old.key)) {
      key = old.key
      oldAt = old.at
    }
  }

  if (!key) {
    const fresh = crypto.randomUUID()
    const at = Date.now()
    save(account, fresh, { at, sums: [fingerprint(fresh, body)], state: 'sending' })
    sentHere.set(fresh, [body])
    return {
      key: fresh,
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

  // Corregir los datos en el mismo formulario no lo vuelve otro pedido, salvo que ya no coincidan ni el nombre ni el
  // celular. Desde otro formulario, solo es seguro que es el mismo si esta pestaña lo envió idéntico, celular incluido.
  const sent = sentHere.get(key) ?? []
  const mayBeOther = previous
    ? previous.mayBeOther || !sent.some((s) => isSameCustomer(s, body))
    : !sent.some((s) => isSame(s, body))
  // Con la duda no se apunta: el siguiente formulario tampoco sabría de cuál de los dos es la clave.
  if (!mayBeOther) sentHere.set(key, [...sent, body])

  const stored = pending.get(key)
  const at = stored?.at ?? previous?.at ?? oldAt ?? Date.now()
  const sums = new Set(stored?.sums).add(fingerprint(key, body))
  const wasMixed =
    oldAt !== undefined || stored?.mixed === true || previous?.wasMixed || previous?.mayBeOther
  save(account, key, {
    at,
    sums: [...sums],
    state: stored?.state ?? 'unsure',
    ...(wasMixed || mayBeOther ? { mixed: true } : {}),
  })
  // Este formulario acaba de enviar estos mismos datos: es su reintento, por antigua que sea la clave.
  const sentAt = previous && isSame(previous.body, body) ? previous.bodyAt : undefined
  return {
    key,
    at,
    isRetry: true,
    isFromOtherForm: previous?.isFromOtherForm ?? true,
    isOld: Date.now() - (sentAt ?? at) >= RETRY_WINDOW_MS,
    mayBeOther,
    wasMixed: wasMixed === true,
    body,
    bodyAt: sentAt ?? Date.now(),
  }
}

/** El servidor no dijo si entró (`unsure`), o no llegó a mirarlo (`asked`): la clave se conserva. */
export function keepAttempt(
  account: string | null,
  key: string,
  state: Exclude<State, 'sending'>,
): void {
  const stored = pendingOf(account).get(key)
  if (stored) save(account, key, { ...stored, state })
}

/** Respuesta definitiva: este envío, y solo este, deja de estar pendiente. */
export function releaseAttempt(account: string | null, key: string): void {
  sentHere.delete(key)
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
 * Respuesta definitiva que no dice nada de los OTROS pedidos que quizá viajaron con la clave (D-R2-2): se suelta y, si los
 * hubo, se conserva su recordatorio con una clave propia, porque la suya ya no sirve. Va sin huella, que sería la misma
 * que la de este: el panel lo dirá una vez, antes del siguiente pedido.
 *
 * - `new`: ningún envío anterior con la clave había entrado. Este se creó ahora, o no se creó ninguno porque hay uno
 *   reciente del mismo cliente (`previousShortId`).
 * - `replayed`: el que entró es uno de los anteriores: este mismo o, con un 409 sin `previousShortId`, uno con otros datos.
 *   Hay duda solo si ya entonces habían viajado dos.
 */
export function settleAttempt(
  account: string | null,
  attempt: Attempt,
  answer: 'new' | 'replayed',
): Reminder | null {
  releaseAttempt(account, attempt.key)
  if (!(attempt.wasMixed || (answer === 'new' && attempt.mayBeOther))) return null
  const key = crypto.randomUUID()
  save(account, key, { at: attempt.at, sums: [], state: 'unsure' })
  return { key, body: attempt.body }
}
