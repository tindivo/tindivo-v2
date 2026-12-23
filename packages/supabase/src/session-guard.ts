import { parseCookieHeader, stringFromBase64URL } from '@supabase/ssr'

/**
 * Las cookies de la sesión son una sola para todas las pestañas, y auth-js decide con lo que leyó ANTES de esperar a la
 * red (medido con 2.106.2, `sign-out-real-library.test.ts`):
 *
 * - `signOut` espera `/logout` y después borra la sesión guardada, aunque ya sea de otra cuenta;
 * - un refresco que llega tarde guarda la sesión de antes encima de la nueva, o borra la nueva si fue rechazado.
 *
 * `signInWithPassword` no toma el candado de la librería, así que otra cuenta puede entrar en esa espera (CAX-D-008).
 * Este `fetch` mira la sesión guardada al llegar la respuesta, justo antes de que la librería actúe, y solo toca esas
 * dos rutas.
 */
interface StoredSession {
  access_token: string
  refresh_token: string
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
    const text = raw.startsWith('base64-') ? stringFromBase64URL(raw.slice(7)) : raw
    const session = JSON.parse(text) as StoredSession | null
    return session?.access_token && session.refresh_token ? session : null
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

/** `leaving`: la cuenta que pulsó «cerrar sesión», si quien llamó la dijo. */
export function sessionGuardFetch(
  storageKey: string,
  leaving: () => string | undefined,
): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)

    if (url.pathname.endsWith('/auth/v1/logout')) {
      const bearer = new Headers(init?.headers).get('authorization') ?? ''
      const mine = identityOf(bearer.replace(/^Bearer /, ''))
      const account = leaving()
      if (account !== undefined && mine.account !== account) return replaced()
      const res = await fetch(input, init)
      const now = storedSession(storageKey)
      return now && identityOf(now.access_token).session !== mine.session ? replaced() : res
    }

    const isRefresh = url.searchParams.get('grant_type') === 'refresh_token'
    if (isRefresh && url.pathname.endsWith('/auth/v1/token')) {
      const res = await fetch(input, init)
      const fresh = await res
        .clone()
        .json()
        .then((b: { access_token?: string }) => b.access_token)
        .catch(() => undefined)
      const now = storedSession(storageKey)
      // Se cerró la sesión mientras respondía: guardar la renovada la reviviría. Solo refresca quien tenía una guardada;
      // entrar con contraseña, OAuth o un enlace de recuperación no pasa por aquí. En el servidor no hay cookies que mirar.
      if (!now) return typeof document === 'undefined' ? res : signedOut()
      const sent = JSON.parse(String(init?.body)) as { refresh_token?: string }
      const isReplaced = fresh
        ? identityOf(now.access_token).session !== identityOf(fresh).session
        : now.refresh_token !== sent.refresh_token
      // Se responde con la sesión que hay, sea cual sea el estado: auth-js la adopta en vez de pisarla o borrarla. También
      // con un 5xx: solo reintenta algunos, y con un 500 borra la guardada.
      return isReplaced ? json(now, 200) : res
    }

    return fetch(input, init)
  }
}
