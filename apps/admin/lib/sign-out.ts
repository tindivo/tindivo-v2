import { closeLocalSession } from '@tindivo/supabase'
import { holdPush, unsubscribeFromPush } from '@tindivo/ui'
import { apiFor } from './api'
import { sessionOwner } from './session-scope'
import { getSupabaseBrowser } from './supabase/client'

/**
 * `error`: la sesión sigue abierta (sin red o un 5xx). Quien pulsó NO ha salido: se le dice y no se enseña el login.
 * `stale`: mientras se cerraba entró otra cuenta en este navegador; no se le cierra ni se le avisa de lo ajeno.
 */
export type SignOutResult = 'ok' | 'error' | 'stale'

export const SIGN_OUT_ERROR = 'No se pudo cerrar la sesión. Revisa tu conexión e intenta de nuevo.'

/** Si ahora hay una dueña y no es quien pulsó, entró otra cuenta. */
function entroOtra(cuenta: string | null): boolean {
  const ahora = sessionOwner()
  return ahora !== null && ahora !== cuenta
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
  // Quién pulsó, fijado antes de la primera espera (CAX-D-002).
  const cuenta = sessionOwner()
  // Antes de la baja: hasta que se sepa si salió, ninguna pestaña vuelve a dar de alta sus avisos (D-R2-5).
  const freno = holdPush(
    cuenta,
    async () => (await getSupabaseBrowser().auth.getSession()).data.session,
    () => !entroOtra(cuenta),
  )
  let cierre: SignOutResult = 'error'
  try {
    cierre = await cerrarComo(cuenta)
    return cierre
  } finally {
    // Con `stale` no se hace nada: ya hay otra cuenta, y el freno era de la sesión que se fue.
    if (cierre === 'ok') freno.signedOut()
    if (cierre === 'error') freno.release()
  }
}

async function cerrarComo(cuenta: string | null): Promise<SignOutResult> {
  const baja = await unsubscribeFromPush(
    (endpoint) =>
      apiFor(cuenta).request<void>('/push/subscriptions', {
        method: 'DELETE',
        body: { endpoint },
      }),
    async () => !entroOtra(cuenta),
  )
  // Un fallo de la baja NO impide salir: se intenta cerrar igual. La fila que
  // quede se recicla sola.
  if (baja === 'failed') {
    console.error('[auth] no se pudo dar de baja el push al cerrar sesión')
  }
  // La sesión del navegador es una sola: si ya es de otra cuenta, cerrarla la echaría a ella.
  if (entroOtra(cuenta)) return 'stale'
  // Se dice quién pulsó: si otra cuenta entra mientras responde el servidor, su sesión no se borra (CAX-D-008).
  const cierre = await closeLocalSession(getSupabaseBrowser(), cuenta)
  return cierre === 'error' && entroOtra(cuenta) ? 'stale' : cierre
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
