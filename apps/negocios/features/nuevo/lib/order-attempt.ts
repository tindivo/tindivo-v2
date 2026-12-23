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
}

const nameOf = (account: string | null, key: string) => `${PREFIX}:${account}:${key}`

/**
 * FNV-1a de 32 bits, con la clave delante: la misma dirección en dos pedidos no da la misma huella. Sin el celular, dos
 * pedidos que solo difieren en él comparten clave: si el primero entró, el servidor responde conflicto y el panel avisa.
 */
function fingerprint(key: string, body: unknown): string {
  let hash = 0x811c9dc5
  const text = JSON.stringify(body, (name, v) => (name === 'customerPhone' ? undefined : v))
  for (const char of key + text) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193)
  }
  return (hash >>> 0).toString(36)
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
 * Devuelve `null` si hay OTRO envío sin confirmar con otros datos: puede ser este mismo pedido escrito distinto, así que
 * no se envía y lo decide la cajera. Solo se pregunta una vez; ese envío conserva su clave.
 */
export function beginAttempt(
  account: string | null,
  body: unknown,
  previous: Attempt | null,
): Attempt | null {
  const pending = pendingOf(account)
  const key =
    previous?.key ?? [...pending].find(([k, s]) => s.sums.includes(fingerprint(k, body)))?.[0]

  if (!key) {
    const doubtful = [...pending].filter(
      ([k, s]) =>
        !askedInMemory.has(k) &&
        (s.state === 'unsure' || (s.state === 'sending' && Date.now() - s.at >= IN_FLIGHT_MS)),
    )
    for (const [k, s] of doubtful) save(account, k, { ...s, state: 'asked' })
    if (doubtful.length > 0) return null
    const fresh = crypto.randomUUID()
    const at = Date.now()
    save(account, fresh, { at, sums: [fingerprint(fresh, body)], state: 'sending' })
    return { key: fresh, at, isRetry: false, isFromOtherForm: false, isOld: false }
  }

  const stored = pending.get(key)
  const at = stored?.at ?? previous?.at ?? Date.now()
  const sums = new Set(stored?.sums).add(fingerprint(key, body))
  save(account, key, { at, sums: [...sums], state: stored?.state ?? 'unsure' })
  return {
    key,
    at,
    isRetry: true,
    isFromOtherForm: previous?.isFromOtherForm ?? true,
    isOld: Date.now() - at >= RETRY_WINDOW_MS,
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
  try {
    localStorage.removeItem(nameOf(account, key))
  } catch {
    // sin almacenamiento no había nada guardado
  }
}
