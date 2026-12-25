import { dropLocalPushSubscription } from './push'

/**
 * EL FRENO DEL PUSH MIENTRAS SE CIERRA LA SESIÓN (D-R2-5). «Cerrar sesión» da de baja los avisos y después espera al
 * servidor, a veces más de 20 s. En ese rato la sesión sigue viva, y cualquier pestaña que vea el permiso concedido y
 * ninguna suscripción la repara sola: el equipo se quedaba recibiendo los pedidos de quien ya salió.
 *
 * La marca va en `localStorage`, que ven todas las pestañas en el momento de enviar. Es de un INICIO DE SESIÓN y no de
 * la cuenta (`session_id` no cambia al renovar el token): si la misma persona vuelve a entrar, no le afecta. Vence sola,
 * por si la pestaña que cerraba murió.
 */
const PREFIX = 'tindivo:push:leaving:'
const EVENT = 'tindivo:push:leaving'
/** Más que lo que tarda un cierre lento. */
const MAX_HOLD_MS = 60_000

/** Lo que se usa de la sesión de Supabase. */
export interface PushSession {
  access_token: string
  user: { id: string }
}

interface Hold {
  /** De qué cierre es: el que falla no suelta el de otra pestaña. */
  id: string
  /** El `session_id`. Sin él vale para cualquier sesión de la cuenta. */
  login?: string
  at: number
}

/** Lo que `localStorage` no aceptó: vale en esta pestaña. */
const memory = new Map<string, Hold>()

function read(userId: string): Hold | null {
  let hold = memory.get(userId) ?? null
  try {
    hold ??= JSON.parse(localStorage.getItem(PREFIX + userId) ?? 'null') as Hold | null
  } catch {
    // Bloqueado o ilegible: no hay freno que respetar.
  }
  // En valor absoluto: si el reloj se atrasó, la hora queda en el futuro y no vencería.
  return hold && Math.abs(Date.now() - hold.at) < MAX_HOLD_MS ? hold : null
}

function write(userId: string, hold: Hold): void {
  try {
    localStorage.setItem(PREFIX + userId, JSON.stringify(hold))
    memory.delete(userId)
  } catch {
    memory.set(userId, hold)
  }
  window.dispatchEvent(new Event(EVENT))
}

function erase(userId: string): void {
  memory.delete(userId)
  try {
    localStorage.removeItem(PREFIX + userId)
  } catch {
    // Bloqueado: no se había guardado.
  }
  window.dispatchEvent(new Event(EVENT))
}

/** El `session_id` del token, sin comprobar la firma: solo sirve para distinguir un inicio de sesión de otro. */
function loginOf(session: PushSession): string | undefined {
  try {
    const payload = session.access_token.split('.')[1] ?? ''
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
    return (claims as { session_id?: string }).session_id
  } catch {
    return undefined
  }
}

/** ¿Esta sesión se está cerrando? Se mira con la misma lectura que da el token, justo antes de dar de alta. */
export function isPushHeld(session: PushSession): boolean {
  const hold = read(session.user.id)
  if (!hold) return false
  const login = loginOf(session)
  return hold.login === undefined || login === undefined || hold.login === login
}

/** ¿Hay un cierre en marcha de esa cuenta? Para saber cuándo volver a mirar, no para decidir un alta. */
export function hasPushHold(userId: string | null): boolean {
  return userId !== null && read(userId) !== null
}

/** Avisa cuando un freno se pone, se suelta o vence, también desde otra pestaña. */
export function subscribePushHold(listener: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const onChange = () => {
    clearTimeout(timer)
    timer = setTimeout(listener, MAX_HOLD_MS)
    listener()
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIX)) onChange()
  }
  // Abierta a mitad de un cierre: el freno se puso antes de que esta escuchara.
  timer = setTimeout(listener, MAX_HOLD_MS)
  window.addEventListener(EVENT, onChange)
  window.addEventListener('storage', onStorage)
  return () => {
    clearTimeout(timer)
    window.removeEventListener(EVENT, onChange)
    window.removeEventListener('storage', onStorage)
  }
}

export interface PushHold {
  /** La salida falló y la cuenta sigue dentro. */
  release: () => void
  /**
   * Salió. El freno se renueva: otra pestaña pudo leer la sesión antes del cierre y no haber enviado aún. Y se suelta la
   * suscripción del navegador, por si el freno venció, la baja falló o la repuso una pestaña con la versión anterior.
   */
  signedOut: () => void
}

/**
 * Se llama al pulsar «Cerrar sesión», ANTES de la baja y de la primera espera.
 *
 * `isMine`: si ya entró otra cuenta, la suscripción es suya y no se toca.
 */
export function holdPush(
  account: string | null,
  readSession: () => Promise<PushSession | null>,
  isMine: () => boolean,
): PushHold {
  const hold: Hold = { id: crypto.randomUUID(), at: Date.now() }
  let userId = account
  let ended = false
  if (userId) write(userId, hold)

  void readSession()
    .then((session) => {
      if (ended || !session || (userId && session.user.id !== userId)) return
      userId = session.user.id
      hold.login = loginOf(session)
      write(userId, hold)
    })
    // Sin leerla, el freno vale para cualquier sesión de la cuenta hasta que venza.
    .catch(() => {})

  return {
    release() {
      ended = true
      if (userId && read(userId)?.id === hold.id) erase(userId)
    },
    signedOut() {
      ended = true
      if (userId) write(userId, { ...hold, at: Date.now() })
      void dropLocalPushSubscription(async () => {
        const session = await readSession()
        return isMine() && (!session || isPushHeld(session))
      })
    },
  }
}
