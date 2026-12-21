import { signOutEverywhere, signOutLocal } from '@tindivo/supabase'
import { dropLocalPushSubscription } from '@tindivo/ui'
import { api, StaleSessionError } from '@/lib/api'
import { getSupabaseBrowser } from '@/lib/supabase/client'
import { captureTouch, signerForTouch, type Touch } from '@/lib/transitions'

/**
 * Lo que devuelve un cierre de sesión:
 *
 * - `ok`: se cerró la sesión de quien pulsó.
 * - `stale`: mientras se esperaba, entró otra cuenta, y no se cerró nada: cerrar «la sesión vigente» habría echado a
 *   quien entró, no a quien pulsó (D-005). Quien llama no navega ni pinta nada: la pantalla ya es de la otra cuenta.
 */
export type SignOutResult = 'ok' | 'stale'

/** ¿Sigue siendo la cuenta que pulsó? Compara la época y, además, la sesión que se lee ahora. */
async function stillSameAccount(touch: Touch): Promise<boolean> {
  return (await signerForTouch(touch)) !== 'stale'
}

/**
 * «Cerrar sesión» en ESTE dispositivo: primero la baja del push (`dropPush`), después la sesión.
 *
 * La identidad se fija al pulsar. Si durante la baja entró otra cuenta, no se cierra nada: `signOutLocal` actúa sobre
 * la sesión vigente, que ya sería la de la otra. Un fallo de la baja (sin red, sin service worker) NO bloquea la
 * salida: quien pulsa «cerrar sesión» tiene que salir.
 */
export async function signOutThisDevice(dropPush: () => Promise<unknown>): Promise<SignOutResult> {
  const touch = captureTouch()
  try {
    await dropPush()
  } catch (err) {
    console.error('[perfil] no se pudo dar de baja el push al salir', err)
  }
  if (!(await stillSameAccount(touch))) return 'stale'
  await signOutLocal(getSupabaseBrowser())
  return 'ok'
}

/**
 * Cierra la sesión en TODOS los dispositivos del motorizado y borra TODAS sus
 * suscripciones push.
 *
 * Para cuando se pierde el teléfono. El botón normal de «cerrar sesión» NO pasa
 * por aquí: ese es local y vive en `/perfil` con el hook de push, que sabe
 * además limpiar el endpoint recordado y el debounce del auto-heal.
 *
 * Las dos mitades son necesarias y ninguna sobra:
 *
 *   - Revocar solo las sesiones deja al teléfono perdido sin poder abrir nada
 *     pero AÚN recibiendo notificaciones, y la vista previa lleva el nombre y
 *     la dirección del cliente. Se corta el acceso y la fuga sigue.
 *   - Borrar solo las suscripciones deja la sesión viva.
 *
 * Orden: primero el push (necesita JWT), después la revocación.
 *
 * La identidad se fija al pulsar (D-005). Si entra otra cuenta en cualquiera de las esperas, se corta ahí y no se
 * revoca nada: `signOutEverywhere` revoca TODAS las sesiones de la cuenta vigente, que ya sería la otra. El DELETE va
 * fijado a quien pulsó (`api` fija la cuenta de las escrituras) y, si se abortó por el cambio de cuenta
 * (`StaleSessionError`), tampoco se sigue. Un fallo de red, en cambio, no bloquea: revocar sigue siendo lo urgente.
 */
export async function signOutEverywhereDevice(): Promise<SignOutResult> {
  const touch = captureTouch()
  try {
    await api.request<void>('/push/subscriptions', { method: 'DELETE', body: { all: true } })
  } catch (err) {
    if (err instanceof StaleSessionError) return 'stale'
    // No bloquea: si esto falla, revocar la sesión sigue siendo lo urgente.
    // Queda registrado porque el usuario creerá que apagó los avisos del
    // equipo perdido y hay que poder saber que no fue así.
    console.error('[auth] no se pudieron borrar las suscripciones push de todos los equipos', err)
  }
  if (!(await stillSameAccount(touch))) return 'stale'
  await dropLocalPushSubscription()
  if (!(await stillSameAccount(touch))) return 'stale'
  await signOutEverywhere(getSupabaseBrowser())
  return 'ok'
}
