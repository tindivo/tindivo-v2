import { type ApiClient, ApiError, createApiClient } from '@tindivo/api-client'
import { StaleSessionError, sessionOwner } from './session-scope'
import { getSupabaseBrowser } from './supabase/client'

const baseUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api/v1'

/**
 * Cliente que solo firma como `account` (CAX-D-002). El token sale de la MISMA lectura que dice de quién es la sesión: si
 * entró otra cuenta mientras se leía, no se envía nada (`StaleSessionError`). Con `null` (todavía no se sabe quién es)
 * firma con la sesión que haya. `isBlocked` mira esa misma lectura: con `true` tampoco se envía.
 */
export function apiFor(
  account: string | null,
  isBlocked: (session: { access_token: string; user: { id: string } }) => boolean = () => false,
): ApiClient {
  return createApiClient({
    baseUrl,
    getAccessToken: async () => {
      const { data } = await getSupabaseBrowser().auth.getSession()
      if (account && data.session && data.session.user.id !== account) throw new StaleSessionError()
      if (data.session && isBlocked(data.session)) throw new StaleSessionError()
      return data.session?.access_token ?? null
    },
  })
}

/** Lecturas y escrituras de quien tiene la sesión AL LLAMAR, no al enviar. */
export const api: ApiClient = {
  request: (path, options) => apiFor(sessionOwner()).request(path, options),
  get: (path, signal) => apiFor(sessionOwner()).get(path, signal),
  post: (path, body, idempotencyKey) => apiFor(sessionOwner()).post(path, body, idempotencyKey),
  put: (path, body) => apiFor(sessionOwner()).put(path, body),
  patch: (path, body) => apiFor(sessionOwner()).patch(path, body),
  delete: (path) => apiFor(sessionOwner()).delete(path),
  getBlob: (path, signal, timeoutMs) => apiFor(sessionOwner()).getBlob(path, signal, timeoutMs),
}

/** Extrae el mensaje legible de un error de API (o un genérico). */
export function errMsg(e: unknown): string {
  return e instanceof ApiError ? (e.problem.detail ?? e.message) : 'Error'
}
