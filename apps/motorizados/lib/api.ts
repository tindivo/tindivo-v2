import { createApiClient } from '@tindivo/api-client'
import { getSupabaseBrowser } from './supabase/client'

const baseUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api/v1'

/** Firma con el JWT de la sesión vigente AL ENVIAR. */
export const api = createApiClient({
  baseUrl,
  getAccessToken: async () => {
    const { data } = await getSupabaseBrowser().auth.getSession()
    return data.session?.access_token ?? null
  },
})

/**
 * Firma SIEMPRE con este token, aunque la sesión cambie entre que se decide y se envía (D-005, R2 de la versión
 * final). Lo usa la cola sin conexión: el token tiene que salir de la misma lectura de sesión que dice de quién es la
 * transición, sin una segunda lectura en medio que pueda devolver otra cuenta.
 */
export function apiWithToken(token: string | null) {
  return createApiClient({ baseUrl, getAccessToken: () => token })
}
