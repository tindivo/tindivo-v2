import { type ApiClient, createApiClient } from '@tindivo/api-client'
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

/**
 * Cliente que solo firma como `account`: el token sale de la misma lectura que dice de quién es la sesión, y si ya es
 * de otra cuenta no se envía nada. Lo usan los cierres de sesión, que esperan antes de llamar. `isBlocked` mira esa misma
 * lectura: con `true` tampoco se envía.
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
        throw new Error('La sesión cambió antes de enviar')
      }
      if (data.session && isBlocked(data.session)) throw new Error('La sesión se está cerrando')
      return data.session?.access_token ?? null
    },
  })
}
