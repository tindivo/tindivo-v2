import { parseCookieHeader, stringFromBase64URL } from '@supabase/ssr'
import { AuthRetryableFetchError, AuthSessionMissingError } from '@supabase/supabase-js'

/**
 * Las cookies de la sesión son una sola para todas las pestañas, y auth-js decide con lo que leyó ANTES de esperar a la
 * red (medido con 2.106.2, `sign-out-real-library.test.ts`):
 *
 * - `signOut` espera `/logout` y después borra la sesión guardada, aunque ya sea de otra cuenta;
 * - un refresco que llega tarde guarda la sesión de antes encima de la nueva, o borra la nueva si fue rechazado.
 *
 * `signInWithPassword` no toma el candado de la librería, así que otra cuenta puede entrar en esa espera (CAX-D-008).
 * Dos defensas:
 *
 * 1. `fetch` mira la sesión guardada al llegar la respuesta. Casi siempre basta, y deja que auth-js adopte la nueva.
 * 2. `protect` decide en la escritura misma (CAX-B-007): comparar y guardar o borrar van juntos bajo un candado que
 *    toman todos los que escriben desde el navegador, también los ingresos. No es el candado de auth-js, siempre se
 *    toma después de ese y dentro no se espera a la red ni a otro candado: no se pueden bloquear entre sí.
 */
interface StoredSession {
  access_token: string
  refresh_token: string
  expires_at: number
}

/** `null` si auth-js tampoco la daría por buena (`_isValidSession`): esa sí la puede borrar. */
function parseSession(text: string | null): StoredSession | null {
  try {
    const session = JSON.parse(text ?? 'null') as StoredSession | null
    return session?.access_token && session.refresh_token && 'expires_at' in session
      ? session
      : null
  } catch {
    return null
  }
}

/** Lee la sesión guardada sin pasar por `auth`: dentro de `signOut` el candado está tomado y `getSession` se colgaría. */
function storedSession(storageKey: string): StoredSession | null {
  if (typeof document === 'undefined') return null
  const cookies = new Map(parseCookieHeader(document.cookie).map((c) => [c.name, c.value ?? '']))
  let raw = cookies.get(storageKey) ?? ''
  // `@supabase/ssr` parte en `clave.0`, `clave.1`… lo que no cabe en una cookie.
  if (!raw) {
    for (let i = 0; cookies.has(`${storageKey}.${i}`); i++) raw += cookies.get(`${storageKey}.${i}`)
  }
  try {
    return parseSession(raw.startsWith('base64-') ? stringFromBase64URL(raw.slice(7)) : raw)
  } catch {
    return null
  }
}

/** De quién es un token y de qué inicio de sesión: `session_id` no cambia al refrescar y sí al volver a entrar. */
function identityOf(token: string): { account?: string; session?: string } {
  try {
    const claims = JSON.parse(stringFromBase64URL(token.split('.')[1] ?? '')) as {
      sub?: string
      session_id?: string
    }
    return { account: claims.sub, session: claims.session_id ?? claims.sub }
  } catch {
    return {}
  }
}

const sessionId = (session: { access_token: string } | null) =>
  session ? identityOf(session.access_token).session : undefined

const bearerOf = (init?: RequestInit) =>
  identityOf((new Headers(init?.headers).get('authorization') ?? '').replace(/^Bearer /, ''))

/** Sin `Response.json`: Safari no lo trae hasta la 17. */
function json(body: unknown, status: number): Response {
  const headers = { 'content-type': 'application/json' }
  return new Response(JSON.stringify(body), { status, headers })
}

/** Un 409 no es ni «esa sesión no existe» (401, 403, 404: auth-js borra la local) ni reintentable (502-504). */
const replaced = () =>
  json({ code: 'session_replaced', msg: 'Otra sesión entró en este navegador' }, 409)

/** Para auth-js, `session_not_found` es «ya no hay sesión»: no guarda nada y avisa a la pestaña. */
const signedOut = () =>
  json({ error_code: 'session_not_found', msg: 'La sesión ya se cerró en este navegador' }, 403)

/** Lo que se usa por dentro de auth-js 2.106.2. Si una versión lo cambia, cae `sign-out-real-library.test.ts`. */
interface AuthInternals {
  storage: {
    getItem(key: string): Promise<string | null>
    setItem(key: string, value: string): Promise<void>
    removeItem(key: string): Promise<void>
  }
  _callRefreshToken(token: string): Promise<{ data: unknown; error: unknown }>
  _notifyAllSubscribers(
    event: string,
    session: { access_token: string } | null,
    broadcast?: boolean,
  ): Promise<void>
}

const PROTECTED = Symbol.for('tindivo.session-guard')

export interface SessionGuard {
  fetch: typeof fetch
  /** Se llama nada más crear el cliente, antes de que auth-js haya podido escribir. */
  protect(client: { auth: object }): void
  /** ¿Hay ahora mismo una sesión guardada en este navegador? */
  hasSession(): boolean
}

/** `leaving`: la cuenta que pulsó «cerrar sesión», si quien llamó la dijo. */
export function createSessionGuard(
  storageKey: string,
  leaving: () => string | undefined,
): SessionGuard {
  /** Sesiones (`session_id`) que esta pestaña ya vio guardadas: volver a guardarlas es continuarlas, no entrar. */
  const known = new Set<string>()
  /** Lo que el servidor dio por cerrado (`session_id` o `refresh_token`): es lo único que se puede borrar. */
  const closed = new Set<string>()

  const remember = (session: StoredSession | null) => {
    const id = sessionId(session)
    if (id) known.add(id)
    return session
  }
  const close = (id: string | undefined) => {
    if (id) closed.add(id)
  }
  const stored = () => remember(storedSession(storageKey))

  /**
   * De uno en uno entre todas las pestañas. Sin Web Locks (están desde Chrome 69 y Safari 15.4, pero solo con HTTPS o
   * en `localhost`) el turno es de esta pestaña, y frente a otra queda la ventana de una sola tarea del navegador.
   */
  let turn: Promise<unknown> = Promise.resolve()
  const alone = <T>(task: () => Promise<T>): Promise<T> => {
    const locks = globalThis.navigator?.locks
    if (locks) return locks.request(`tindivo:${storageKey}:write`, task) as Promise<T>
    const mine = turn.then(task)
    turn = mine.catch(() => {})
    return mine
  }

  const protect: SessionGuard['protect'] = (client) => {
    const auth = client.auth as AuthInternals & { [PROTECTED]?: true }
    // `@supabase/ssr` devuelve siempre el mismo cliente en una página: envuelto dos veces se bloquearía a sí mismo.
    if (typeof document === 'undefined' || auth[PROTECTED]) return
    auth[PROTECTED] = true

    const { storage } = auth
    const getItem = storage.getItem.bind(storage)
    const setItem = storage.setItem.bind(storage)
    const removeItem = storage.removeItem.bind(storage)

    storage.getItem = async (key) => {
      const value = await getItem(key)
      if (key === storageKey) remember(parseSession(value))
      return value
    }

    storage.setItem = (key, value) => {
      if (key !== storageKey) return setItem(key, value)
      return alone(async () => {
        const next = parseSession(value)
        const id = sessionId(next)
        // Un ingreso trae una sesión nunca vista y siempre se guarda. Lo demás (un refresco, unos datos cambiados)
        // continúa la suya: si ya no está, ni pisa a quien entró ni la revive.
        if (next && id && known.has(id)) {
          const now = stored()
          // Reintentable para auth-js: con cualquier otro error iría a borrar la sesión guardada.
          if (sessionId(now) !== id) throw new AuthRetryableFetchError('session_replaced', 409)
          // Otra pestaña ya la renovó y la de aquí es más vieja.
          if (now && now.expires_at > next.expires_at) return
        }
        await setItem(key, value)
        // Se relee antes de soltar el turno, para que la escritura ya esté donde la leen las otras pestañas.
        stored()
      })
    }

    storage.removeItem = (key) => {
      if (key !== storageKey) return removeItem(key)
      return alone(async () => {
        const now = stored()
        if (now && !closed.has(sessionId(now) ?? '') && !closed.has(now.refresh_token)) return
        await removeItem(key)
        stored()
      })
    }

    // Un refresco que no se pudo guardar, o cuyo rechazo ya no es de la sesión que hay, responde con la que hay.
    const refresh = auth._callRefreshToken.bind(auth)
    auth._callRefreshToken = async (token) => {
      const result = await refresh(token)
      if (!result.error) return result
      const now = stored()
      if (now) return now.refresh_token === token ? result : { data: now, error: null }
      const refused = (result.error as { status?: number }).status === 409
      return refused ? { data: null, error: new AuthSessionMissingError() } : result
    }

    // Por aquí pasa todo aviso, propio o de otra pestaña, también el que le cambia el token a Realtime. Entre guardar y
    // avisar puede haber entrado otra cuenta: entonces se avisa de la sesión que hay, y solo en esta pestaña.
    const notify = auth._notifyAllSubscribers.bind(auth)
    auth._notifyAllSubscribers = (event, session, broadcast) => {
      const now = stored()
      if (sessionId(now) === sessionId(session)) return notify(event, session, broadcast)
      return now ? notify('SIGNED_IN', now, false) : notify('SIGNED_OUT', null, false)
    }
  }

  const guardedFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)

    if (url.pathname.endsWith('/auth/v1/logout')) {
      const mine = bearerOf(init)
      const account = leaving()
      if (account !== undefined && mine.account !== account) return replaced()
      const res = await fetch(input, init)
      // Las respuestas con las que auth-js borra la sesión.
      if (res.ok || [401, 403, 404].includes(res.status)) close(mine.session)
      const now = stored()
      return now && sessionId(now) !== mine.session ? replaced() : res
    }

    if (url.pathname.endsWith('/auth/v1/user')) {
      const res = await fetch(input, init)
      if (res.ok) return res
      // Esa sesión se cerró desde otro aparato: auth-js borra la guardada, y está bien si es esa misma.
      const body = await res
        .clone()
        .json()
        .catch(() => null)
      if ([body?.code, body?.error_code].includes('session_not_found')) {
        close(bearerOf(init).session)
      }
      return res
    }

    const isRefresh = url.searchParams.get('grant_type') === 'refresh_token'
    if (isRefresh && url.pathname.endsWith('/auth/v1/token')) {
      const res = await fetch(input, init)
      const fresh = await res
        .clone()
        .json()
        .then((b: { access_token?: string }) => b.access_token)
        .catch(() => undefined)
      const sent = JSON.parse(String(init?.body)) as { refresh_token?: string }
      if (!fresh) close(sent.refresh_token)
      const now = stored()
      // Se cerró la sesión mientras respondía: guardar la renovada la reviviría. Solo refresca quien tenía una guardada;
      // entrar con contraseña, OAuth o un enlace de recuperación no pasa por aquí. En el servidor no hay cookies que mirar.
      if (!now) return typeof document === 'undefined' ? res : signedOut()
      const isReplaced = fresh
        ? sessionId(now) !== identityOf(fresh).session
        : now.refresh_token !== sent.refresh_token
      // Se responde con la sesión que hay, sea cual sea el estado: auth-js la adopta en vez de pisarla o borrarla. También
      // con un 5xx: solo reintenta algunos, y con un 500 borra la guardada.
      return isReplaced ? json(now, 200) : res
    }

    return fetch(input, init)
  }

  return { fetch: guardedFetch, protect, hasSession: () => stored() !== null }
}
