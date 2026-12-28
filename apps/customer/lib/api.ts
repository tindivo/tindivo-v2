import { type ApiClient, createApiClient } from '@tindivo/api-client'
import { savedAccount } from '@tindivo/supabase'
import { getSupabaseBrowser } from './supabase/client'

const baseUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api/v1'

/** Cliente de la API REST de Tindivo. Adjunta el Bearer token de la sesión. */
export const api = createApiClient({
  baseUrl,
  getAccessToken: async () => {
    const { data } = await getSupabaseBrowser().auth.getSession()
    return data.session?.access_token ?? null
  },
})

/** Lo que se lee cuando entró otra cuenta en este navegador. Va con «Cambiar de cuenta» (`components/switch-account.tsx`). */
export const NOT_SENT = 'No se envió: entró otra cuenta. Entra con la tuya.'

/** Entró otra cuenta en este navegador, y el pedido ya había salido. Va con «Cambiar de cuenta», como `NOT_SENT`. */
export const SENT_BY_OTHER = 'Tu pedido sí se envió. Entra con tu cuenta para verlo.'

/** Lo mismo, cuando de un envío anterior no se supo la respuesta: ni salió ni no salió. Texto de Android. */
export const UNKNOWN_BY_OTHER = 'No sabemos si tu pedido anterior llegó'

/** Entró otra cuenta en este navegador y la petición NO se envió. No es un `ApiError`: el servidor no dijo nada. */
export class SessionChangedError extends Error {
  constructor() {
    super(NOT_SENT)
    this.name = 'SessionChangedError'
  }
}

/** La sesión del navegador es una sola para todas las pestañas. ¿La que hay ahora es de otra cuenta que `account`? */
export function isOtherAccountIn(account: string | null): boolean {
  const now = savedAccount(getSupabaseBrowser())
  return now !== null && now !== account
}

/**
 * Cliente que solo firma como `account`: el token sale de la misma lectura que dice de quién es la sesión, y si ya es
 * de otra cuenta no se envía nada. Lo usan el envío del pedido, lo que se guarda en el perfil, borrar la cuenta y los
 * cierres de sesión. `isBlocked` mira esa misma lectura: con `true` tampoco se envía.
 */
export function apiFor(
  account: string | null,
  isBlocked: (session: { access_token: string; user: { id: string } }) => boolean = () => false,
): ApiClient {
  return createApiClient({
    baseUrl,
    getAccessToken: async () => {
      const { data } = await getSupabaseBrowser().auth.getSession()
      if (data.session && data.session.user.id !== account) {
        throw new SessionChangedError()
      }
      if (data.session && isBlocked(data.session)) throw new Error('La sesión se está cerrando')
      return data.session?.access_token ?? null
    },
  })
}
