import { createApiClient, type RequestOptions } from '@tindivo/api-client'
import { sessionAccount, sessionOwner } from './session-scope'
import { getSupabaseBrowser } from './supabase/client'

const baseUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api/v1'

/**
 * Una escritura que se abortó sin enviarse porque la cuenta ya no era la de quien la pidió (D-005). Quien llama la
 * trata como cualquier fallo: no celebra nada.
 */
export class StaleSessionError extends Error {
  constructor() {
    super('La sesión cambió antes de enviar')
    this.name = 'StaleSessionError'
  }
}

async function currentSession() {
  const { data } = await getSupabaseBrowser().auth.getSession()
  return data.session
}

/** Lecturas: firman con la sesión vigente AL ENVIAR. Quien publica lo leído lo descarta si cambió la cuenta. */
const reads = createApiClient({
  baseUrl,
  getAccessToken: async () => (await currentSession())?.access_token ?? null,
})

/**
 * ESCRITURAS: de quién son se fija AL LLAMAR (D-005, revisión ajena, cuarta pasada). El token se lee de forma
 * asíncrona; si al leerlo la cuenta ya cambió, o la sesión es de otro que el dueño de cuando se pidió, no se envía
 * nada. Sin esto, A pulsaba «Ir a turno» (o responder un traspaso, o entregar efectivo) y si entraba B mientras tanto
 * la escritura salía a nombre de B.
 *
 * Se compara la CUENTA (`sessionAccount`) y no la época: en el arranque el dueño se conoce mientras se lee el token
 * (sin dueño→A), y eso no es otra cuenta.
 */
function pinnedWrites() {
  const account = sessionAccount()
  const owner = sessionOwner()
  return createApiClient({
    baseUrl,
    getAccessToken: async () => {
      const session = await currentSession()
      if (sessionAccount() !== account) throw new StaleSessionError()
      if (owner != null && session != null && session.user.id !== owner)
        throw new StaleSessionError()
      return session?.access_token ?? null
    },
  })
}

export const api = {
  ...reads,
  request: <T>(path: string, options: RequestOptions = {}) =>
    (options.method ?? 'GET') === 'GET'
      ? reads.request<T>(path, options)
      : pinnedWrites().request<T>(path, options),
  post: <T>(path: string, body: unknown, idempotencyKey?: string) =>
    pinnedWrites().post<T>(path, body, idempotencyKey),
  put: <T>(path: string, body: unknown) => pinnedWrites().put<T>(path, body),
  patch: <T>(path: string, body: unknown) => pinnedWrites().patch<T>(path, body),
  delete: <T>(path: string) => pinnedWrites().delete<T>(path),
}

/**
 * Firma SIEMPRE con este token, aunque la sesión cambie entre que se decide y se envía (D-005, R2 de la versión
 * final). Lo usa la cola sin conexión: el token tiene que salir de la misma lectura de sesión que dice de quién es la
 * transición, sin una segunda lectura en medio que pueda devolver otra cuenta.
 */
export function apiWithToken(token: string | null) {
  return createApiClient({ baseUrl, getAccessToken: () => token })
}
