import { signOutLocal } from '@tindivo/supabase'
import { unsubscribeFromPush } from '@tindivo/ui'
import { api } from './api'
import { getSupabaseBrowser } from './supabase/client'

/**
 * `error`: el servidor no confirmó el cierre (sin red o un 5xx) y `supabase-js` conservó la sesión. Quien pulsó NO ha
 * salido: quien llama lo dice y no enseña el login.
 */
export type SignOutResult = 'ok' | 'error'

export const SIGN_OUT_ERROR = 'No se pudo cerrar la sesión. Revisa tu conexión e intenta de nuevo.'

/**
 * Única salida de sesión del panel de administración: desengancha el
 * dispositivo de los avisos y cierra SU sesión, sin tocar las de los demás.
 *
 * El orden no es negociable: `DELETE /push/subscriptions` va autenticado, así
 * que después del `signOutLocal` ya no hay JWT con el que borrar la fila y el
 * navegador seguiría recibiendo avisos de una cuenta de la que ya se salió.
 */
export async function signOutDevice(): Promise<SignOutResult> {
  const baja = await unsubscribeFromPush((endpoint) =>
    api.request<void>('/push/subscriptions', { method: 'DELETE', body: { endpoint } }),
  )
  // Un fallo de la baja NO impide salir: se intenta
  // cerrar igual. La fila que quede se recicla sola.
  if (baja === 'failed') {
    console.error('[auth] no se pudo dar de baja el push al cerrar sesión')
  }
  const { error } = await signOutLocal(getSupabaseBrowser())
  if (error) {
    console.error('[auth] no se pudo cerrar la sesión', error)
    return 'error'
  }
  return 'ok'
}
