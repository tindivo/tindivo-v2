import {
  createChunks,
  DEFAULT_COOKIE_OPTIONS,
  isChunkLike,
  parseCookieHeader,
  serializeCookieHeader,
  stringFromBase64URL,
  stringToBase64URL,
} from '@supabase/ssr'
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
 *    toma después de ese y dentro no se espera nada: no se pueden bloquear entre sí.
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

/**
 * Guarda (o borra, con `null`) en el formato de `@supabase/ssr`, pero de una vez: con la suya, entre comparar y escribir
 * hay esperas. Lo nuevo va antes de quitar lo que sobra, para que otra pestaña lea o la anterior o la nueva.
 */
function writeCookies(storageKey: string, value: string | null) {
  const set = (name: string, text: string, maxAge = DEFAULT_COOKIE_OPTIONS.maxAge) => {
    // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store es asíncrona, y aquí no puede haber esperas.
    document.cookie = serializeCookieHeader(name, text, { ...DEFAULT_COOKIE_OPTIONS, maxAge })
  }
  const before = parseCookieHeader(document.cookie).map((c) => c.name)
  const chunks = value ? createChunks(storageKey, `base64-${stringToBase64URL(value)}`) : []
  for (const c of chunks) set(c.name, c.value)
  for (const name of before) {
    if (isChunkLike(name, storageKey) && !chunks.some((c) => c.name === name)) set(name, '', 0)
  }
}

/** Hay cookies de la sesión, pero no se leen: otra pestaña las está escribiendo, o están rotas. */
function isUnreadable(storageKey: string): boolean {
  if (typeof document === 'undefined' || storedSession(storageKey)) return false
  return parseCookieHeader(document.cookie).some((c) => isChunkLike(c.name, storageKey))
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

/**
 * De quién es un token y de qué inicio de sesión: `session_id` no cambia al refrescar y sí al volver a entrar. Sin él,
 * `session` es la cuenta: sirve para no confundir a A con B, no para saber si volvió a entrar (`login`).
 */
function identityOf(token: string): { account?: string; session?: string; login?: string } {
  try {
    const claims = JSON.parse(stringFromBase64URL(token.split('.')[1] ?? '')) as {
      sub?: string
      session_id?: string
    }
    const login = claims.session_id
    return { account: claims.sub, session: login ?? claims.sub, login }
  } catch {
    return {}
  }
}

const sessionId = (session: { access_token: string } | null) =>
  session ? identityOf(session.access_token).session : undefined

const loginId = (session: { access_token: string } | null) =>
  session ? identityOf(session.access_token).login : undefined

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

/**
 * Lo que se usa por dentro de auth-js: por eso su versión está fija en `pnpm-workspace.yaml`. Al subirla, manda
 * `sign-out-real-library.test.ts`. Lo que falte se queda sin proteger, y se registra: no impide entrar.
 */
interface AuthInternals {
  storage: {
    getItem(key: string): Promise<string | null>
    setItem(key: string, value: string): Promise<void>
    removeItem(key: string): Promise<void>
  }
  _callRefreshToken(token: string): Promise<{ data: unknown; error: unknown }>
  _notifyAllSubscribers(
    event: string,
    session: { access_token: string; refresh_token?: string } | null,
    broadcast?: boolean,
  ): Promise<void>
}

/** Lo que se espera el turno. Dentro no se espera nada: quien lo retenga más está congelado (un móvil en segundo plano). */
const TURN_MS = 5_000

const PROTECTED = Symbol.for('tindivo.session-guard')

export interface SessionGuard {
  fetch: typeof fetch
  /** Se llama nada más crear el cliente, antes de que auth-js haya podido escribir. */
  protect(client: { auth: object }): void
  /** De quién es la sesión guardada ahora mismo en este navegador, o `null` si no hay. */
  saved(): { account?: string } | null
}

/**
 * `leaving`: la cuenta que pulsó «cerrar sesión», si quien llamó la dijo. `onRevokedEverywhere`: el servidor contestó
 * que cerró la sesión en todos los dispositivos.
 */
export function createSessionGuard(
  storageKey: string,
  leaving: () => string | undefined,
  onRevokedEverywhere: () => void = () => {},
): SessionGuard {
  /** Sesiones (`session_id`) que esta pestaña ya vio guardadas: volver a guardarlas es continuarlas, no entrar. */
  const known = new Set<string>()
  /**
   * Lo único que se puede borrar: la sesión que el servidor cerró o ya no conoce, y el `refresh_token` de una renovación
   * sin éxito. Entra también con un 503: esto solo deja borrar CUANDO auth-js lo pide, y con un 503 no lo pide. Guardar
   * no lo mira, así que esa sesión se puede renovar después.
   */
  const closed = new Set<string>()

  const remember = (session: StoredSession | null) => {
    const id = loginId(session)
    if (id) known.add(id)
    return session
  }
  const close = (id: string | undefined) => {
    if (id) closed.add(id)
  }
  const stored = () => remember(storedSession(storageKey))

  /**
   * Comparar y escribir, de uno en uno entre todas las pestañas. `task` es síncrona: dentro de una pestaña nada se cuela,
   * y quien tuvo el turno congelado compara al despertar con lo que haya entonces, aunque se lo hayan quitado. Le llega
   * `late` si se lo quitaron o si pasó de su plazo.
   *
   * Sin Web Locks (están desde Chrome 69 y Safari 15.4, pero solo con HTTPS o en `localhost`) queda, frente a otra
   * pestaña, la ventana de una escritura.
   */
  const alone = (task: (late: boolean) => void) =>
    new Promise<void>((resolve, reject) => {
      const start = Date.now()
      let done = false
      const run = (late = false) => {
        if (done) return
        done = true
        try {
          task(late)
          resolve()
        } catch (e) {
          reject(e)
        }
      }
      const locks = globalThis.navigator?.locks
      if (!locks) return run()
      const name = `tindivo:${storageKey}:write`
      const wait = new AbortController()
      const timer = setTimeout(() => wait.abort(), TURN_MS)
      // El segundo de margen es para que quien espera despierto y se cansa no cuente como congelado.
      const isLate = () => Date.now() - start > TURN_MS + (wait.signal.aborted ? 1_000 : 0)
      locks
        .request(name, { signal: wait.signal }, () => {
          clearTimeout(timer)
          run(isLate())
        })
        .catch(() => {
          clearTimeout(timer)
          // Se lo quitaron antes de usarlo.
          if (done || !wait.signal.aborted) return run(true)
          // Venció el plazo: se quita el turno a quien lo retiene, para que nadie más tenga que esperar.
          return locks.request(name, { steal: true }, () => run(isLate()))
        })
        .catch(() => run(true))
    })

  const protectStorage = (storage: AuthInternals['storage']) => {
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
      const next = parseSession(value)
      const login = loginId(next)
      const isNew = !login || !known.has(login)
      const before = sessionId(stored())
      return alone((late) => {
        const now = stored()
        // Un ingreso trae una sesión nunca vista y se guarda, salvo que se quedara congelado y entrara otra cuenta. Lo
        // demás (un refresco, unos datos cambiados) continúa la suya: si ya no está, ni pisa a quien entró ni la revive.
        const isReplaced = isNew
          ? late && now !== null && sessionId(now) !== before
          : loginId(now) !== login
        // Reintentable para auth-js: con cualquier otro error iría a borrar la sesión guardada.
        if (isReplaced)
          throw new AuthRetryableFetchError('Otra sesión entró en este navegador', 409)
        // Otra pestaña ya la renovó y la de aquí es más vieja.
        if (!isNew && now && next && now.expires_at > next.expires_at) return
        writeCookies(storageKey, value)
        // Se relee antes de soltar el turno, para que la escritura ya esté donde la leen las otras pestañas.
        stored()
      })
    }

    storage.removeItem = (key) => {
      if (key !== storageKey) return removeItem(key)
      return alone(() => {
        const now = stored()
        if (now && !closed.has(sessionId(now) ?? '') && !closed.has(now.refresh_token)) return
        writeCookies(storageKey, null)
        stored()
      })
    }
  }

  const protect: SessionGuard['protect'] = (client) => {
    const auth = client.auth as Partial<AuthInternals> & { [PROTECTED]?: true }
    // `@supabase/ssr` devuelve siempre el mismo cliente en una página: basta con envolverlo una vez.
    if (typeof document === 'undefined' || auth[PROTECTED]) return
    auth[PROTECTED] = true
    const { storage, _callRefreshToken, _notifyAllSubscribers } = auth
    const missing: string[] = []

    const hasAll = (['getItem', 'setItem', 'removeItem'] as const).every(
      (m) => typeof storage?.[m] === 'function',
    )
    if (storage && hasAll) protectStorage(storage)
    else missing.push('storage')

    // Un refresco que no se pudo guardar, que ya no es de la sesión que hay, o más viejo que el guardado, responde con la
    // que hay.
    if (_callRefreshToken) {
      const refresh = _callRefreshToken.bind(auth)
      auth._callRefreshToken = async (token) => {
        const result = await refresh(token)
        const now = stored()
        const mine = result.error ? token : (result.data as StoredSession | null)?.refresh_token
        if (now) return now.refresh_token === mine ? result : { data: now, error: null }
        const refused = (result.error as { status?: number } | null)?.status === 409
        return refused ? { data: null, error: new AuthSessionMissingError() } : result
      }
    } else missing.push('_callRefreshToken')

    // Por aquí pasan los avisos de esta pestaña y los de las otras, también el que le cambia el token a Realtime. Todos
    // menos `INITIAL_SESSION`, que auth-js entrega aparte con lo que acaba de leer. Entre guardar y avisar puede haber
    // entrado otra cuenta: entonces se avisa de la sesión que hay, y solo en esta pestaña.
    if (_notifyAllSubscribers) {
      const notify = _notifyAllSubscribers.bind(auth)
      auth._notifyAllSubscribers = async (event, session, broadcast) => {
        const now = stored()
        if (!now && isUnreadable(storageKey)) {
          // Otra pestaña está a mitad de guardar, y avisará al terminar: «sin sesión» sería falso.
          return session ? notify(event, session, broadcast) : undefined
        }
        if (sessionId(now) !== sessionId(session)) {
          return now ? notify('SIGNED_IN', now, false) : notify('SIGNED_OUT', null, false)
        }
        const isOlder = now && session?.refresh_token !== now.refresh_token
        return notify(event, isOlder ? now : session, broadcast)
      }
    } else missing.push('_notifyAllSubscribers')

    if (missing.length > 0) {
      console.error(
        '[auth] auth-js cambió por dentro, sesión sin proteger entre pestañas:',
        missing,
      )
    }
  }

  const guardedFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)

    if (url.pathname.endsWith('/auth/v1/logout')) {
      const mine = bearerOf(init)
      const account = leaving()
      if (account !== undefined && mine.account !== account) return replaced()
      const res = await fetch(input, init)
      if (res.ok && url.searchParams.get('scope') === 'global') onRevokedEverywhere()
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
      if (!now) {
        return typeof document === 'undefined' || isUnreadable(storageKey) ? res : signedOut()
      }
      const isReplaced = fresh
        ? sessionId(now) !== identityOf(fresh).session
        : now.refresh_token !== sent.refresh_token
      // Se responde con la sesión que hay, sea cual sea el estado: auth-js la adopta en vez de pisarla o borrarla. También
      // con un 5xx: solo reintenta algunos, y con un 500 borra la guardada.
      return isReplaced ? json(now, 200) : res
    }

    return fetch(input, init)
  }

  const saved = () => {
    const now = stored()
    if (now) return { account: identityOf(now.access_token).account }
    return isUnreadable(storageKey) ? {} : null
  }

  return { fetch: guardedFetch, protect, saved }
}
