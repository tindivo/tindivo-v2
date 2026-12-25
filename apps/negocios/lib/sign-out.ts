import { closeLocalSession } from '@tindivo/supabase'
import { holdPush, unsubscribeFromPush } from '@tindivo/ui'
import { olvidarApagado } from '@/hooks/use-push-status'
import { apiFor } from './api'
import { endSession, sessionOwner } from './session-scope'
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
 * Única salida de sesión del panel: desengancha el dispositivo de los avisos y
 * cierra SU sesión, sin tocar las de los demás dispositivos del negocio.
 *
 * El orden no es negociable: `DELETE /push/subscriptions` va autenticado, así
 * que después del `signOutLocal` ya no hay JWT con el que borrar la fila y el
 * navegador se quedaría sonando con pedidos de una cuenta de la que la cajera
 * acaba de salir.
 *
 * Existe como módulo propio porque el panel cierra sesión desde dos sitios
 * (el chrome y el editor de ítems) y los dos tienen que hacer exactamente esto.
 */
export async function signOutDevice(): Promise<SignOutResult> {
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
  // Un fallo de la baja NO impide salir: quien pulsa «cerrar sesión» tiene que
  // poder intentarlo igual. La fila que quede se recicla sola — el siguiente
  // que entre en este navegador reclama el endpoint en el POST.
  if (baja === 'failed') {
    console.error('[auth] no se pudo dar de baja el push al cerrar sesión')
  }
  // La sesión del navegador es una sola: si ya es de otra cuenta, cerrarla la echaría a ella.
  if (entroOtra(cuenta)) return 'stale'
  // Se dice quién pulsó: si otra cuenta entra mientras responde el servidor, su sesión no se borra (CAX-D-008).
  const cierre = await closeLocalSession(getSupabaseBrowser(), cuenta)
  if (cierre === 'stale') return 'stale'
  if (cierre === 'error') {
    console.error('[auth] no se pudo cerrar la sesión')
    // La cajera sigue dentro, en la misma sesión: conserva lo que sabe de cada pago (CAX-D-001).
    return entroOtra(cuenta) ? 'stale' : 'error'
  }
  // Solo ahora está cerrada, y solo ahora se suelta lo suyo (la memoria de «Sí, me llegó»): lo que aún esté en vuelo no
  // se le apunta a la siguiente (D-005). Si ya entró otra, el cambio de cuenta lo soltó.
  if (sessionOwner() === cuenta) endSession()
  // El «apagué los avisos en esta tablet» es de quien lo decidió, no del
  // navegador. Si sobreviviera al cierre de sesión, el siguiente turno
  // arrancaría mudo sin que nadie pueda saber por qué: el estado se vería
  // exactamente igual que un equipo recién estrenado. Ver `APAGADO_KEY`.
  olvidarApagado()
  return entroOtra(cuenta) ? 'stale' : 'ok'
}

let cerrando = false

/**
 * Lo que hace el botón «Cerrar sesión»: sale (`alSalir`) o avisa. Una segunda pulsación mientras se cierra no
 * hace nada: sin red el cierre tarda unos 25 s y saldrían dos avisos.
 */
export async function closeSession(alSalir: () => void): Promise<void> {
  if (cerrando) return
  cerrando = true
  try {
    const cierre = await signOutDevice()
    if (cierre === 'ok') alSalir()
    if (cierre === 'error') alert(SIGN_OUT_ERROR)
  } finally {
    cerrando = false
  }
}
