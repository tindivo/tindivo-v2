import { closeLocalSession } from '@tindivo/supabase'
import { unsubscribeFromPush } from '@tindivo/ui'
import { api } from './api'
import { getSupabaseBrowser } from './supabase/client'

/**
 * `error`: la sesión sigue abierta (sin red o un 5xx). Quien pulsó NO ha salido: se le dice y no se enseña el login.
 * `stale`: mientras se cerraba entró otra cuenta en este navegador; no se le cierra ni se le avisa de lo ajeno.
 */
export type SignOutResult = 'ok' | 'error' | 'stale'

export const SIGN_OUT_ERROR = 'No se pudo cerrar la sesión. Revisa tu conexión e intenta de nuevo.'

/** La cuenta con sesión ahora mismo; `null` si no hay o no se pudo leer. */
async function cuentaActual(): Promise<string | null> {
  try {
    const { data } = await getSupabaseBrowser().auth.getSession()
    return data.session?.user.id ?? null
  } catch {
    return null
  }
}

/**
 * Única salida de sesión del panel de administración: desengancha el
 * dispositivo de los avisos y cierra SU sesión, sin tocar las de los demás.
 *
 * El orden no es negociable: `DELETE /push/subscriptions` va autenticado, así
 * que después del `signOutLocal` ya no hay JWT con el que borrar la fila y el
 * navegador seguiría recibiendo avisos de una cuenta de la que ya se salió.
 */
export async function signOutDevice(): Promise<SignOutResult> {
  const cuenta = await cuentaActual()
  const entroOtra = async () => {
    // Sin saber quién pulsó no hay con qué comparar. Tampoco se lee: sin red cada lectura tarda.
    if (cuenta === null) return false
    const ahora = await cuentaActual()
    return ahora !== null && ahora !== cuenta
  }
  const baja = await unsubscribeFromPush(
    (endpoint) =>
      api.request<void>('/push/subscriptions', { method: 'DELETE', body: { endpoint } }),
    async () => !(await entroOtra()),
  )
  // Un fallo de la baja NO impide salir: se intenta cerrar igual. La fila que
  // quede se recicla sola.
  if (baja === 'failed') {
    console.error('[auth] no se pudo dar de baja el push al cerrar sesión')
  }
  // La sesión del navegador es una sola: si ya es de otra cuenta, cerrarla la echaría a ella.
  if (await entroOtra()) return 'stale'
  // Se dice quién pulsó: si otra cuenta entra mientras responde el servidor, su sesión no se borra (CAX-D-008).
  const cierre = await closeLocalSession(getSupabaseBrowser(), cuenta ?? undefined)
  return cierre === 'error' && (await entroOtra()) ? 'stale' : cierre
}

let cerrando = false

/**
 * Lo que hace el botón «Cerrar sesión»: si falla, avisa. Una segunda pulsación mientras se cierra no
 * hace nada: sin red el cierre tarda unos 25 s y saldrían dos avisos.
 */
export async function closeSession(): Promise<void> {
  if (cerrando) return
  cerrando = true
  try {
    if ((await signOutDevice()) === 'error') alert(SIGN_OUT_ERROR)
  } finally {
    cerrando = false
  }
}
