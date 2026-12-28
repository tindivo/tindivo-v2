import { savedAccount, signOutEverywhere, signOutLocal } from '@tindivo/supabase'
import { dropLocalPushSubscription } from '@tindivo/ui'
import { api, StaleSessionError } from '@/lib/api'
import { sessionEpoch, sessionOwner } from '@/lib/session-scope'
import { getSupabaseBrowser } from '@/lib/supabase/client'
import { captureTouch, signerForTouch, type Touch } from '@/lib/transitions'

/**
 * Lo que devuelve un cierre de sesión:
 *
 * - `ok`: se cerró la sesión de quien pulsó.
 * - `stale`: mientras se esperaba, entró otra cuenta, y no se cerró nada: cerrar «la sesión vigente» habría echado a
 *   quien entró, no a quien pulsó (D-005). Quien llama no navega ni pinta nada: la pantalla ya es de la otra cuenta.
 * - `error`: el servidor no confirmó el cierre (sin red o un 5xx). `supabase-js` conserva la sesión en ese caso, así que
 *   quien pulsó NO ha salido: quien llama lo dice y no navega.
 */
export type SignOutResult = 'ok' | 'stale' | 'error'

/** ¿Sigue siendo la cuenta que pulsó? Compara la época y, además, la sesión que se lee ahora. */
async function stillSameAccount(touch: Touch): Promise<boolean> {
  return (await signerForTouch(touch)) !== 'stale'
}

/**
 * Tras un cierre fallido: ¿entró otra cuenta? Se mira sin esperar. `getSession()` haría cola detrás de un `/logout` que
 * sigue sin contestar (otra pestaña le quitó el candado a auth-js), y quien pulsó no vería ningún aviso.
 */
function otherAccountIn(touch: Touch): boolean {
  const saved = savedAccount(getSupabaseBrowser())
  return (
    sessionEpoch() !== touch.epoch ||
    (saved !== null && touch.owner !== null && saved !== touch.owner)
  )
}

/**
 * «Cerrar sesión» en ESTE dispositivo: primero la baja del push (`dropPush`), después la sesión.
 *
 * La identidad se fija al pulsar. Si durante la baja entró otra cuenta, no se cierra nada: `signOutLocal` actúa sobre
 * la sesión vigente, que ya sería la de la otra. Un fallo de la baja (sin red, sin service worker) NO bloquea el
 * intento de salir. Si lo que falla es el cierre mismo, devuelve `error`.
 */
export async function signOutThisDevice(dropPush: () => Promise<unknown>): Promise<SignOutResult> {
  const touch = captureTouch()
  try {
    await dropPush()
  } catch (err) {
    console.error('[perfil] no se pudo dar de baja el push al salir', err)
  }
  if (!(await stillSameAccount(touch))) return 'stale'
  // Se dice quién pulsó: si otra cuenta entra mientras responde el servidor, su sesión no se borra (CAX-D-008).
  const { error } = await signOutLocal(getSupabaseBrowser(), touch.owner)
  // Si entró otra cuenta mientras respondía, el aviso saldría en su pantalla: es `stale`.
  if (error) return otherAccountIn(touch) ? 'stale' : 'error'
  return 'ok'
}

/**
 * La cuenta que pulsó ya no está. Si entró otra, es `stale` y no se pinta nada en su pantalla. Si no hay nadie dentro,
 * la sesión murió a medias (p. ej. el refresh ya no vale): se lanza para que `/perfil` avise, porque quien perdió el
 * teléfono vería el login y creería que cerró todo, cuando no se revocó nada (S-1).
 */
function staleOrLost(): 'stale' {
  if (sessionOwner() !== null) return 'stale'
  throw new OtherDevicesOpenError('La sesión terminó sin revocar los otros dispositivos')
}

/** De aquí ya se salió y los demás no se cerraron: reintentar no sirve, hay que entrar otra vez. */
class OtherDevicesOpenError extends Error {
  readonly code = 'global_sign_out_unconfirmed'
}

/** Qué decirle a quien pidió cerrar en todos y no se pudo: con la sesión de aquí perdida, no es cosa de la red. */
export function signOutEverywhereMessage(err: unknown): string {
  return (err as { code?: string } | null)?.code === 'global_sign_out_unconfirmed'
    ? 'No pudimos cerrar tus otros celulares. Entra otra vez y repítelo.'
    : 'No se pudo completar. Revisa tu conexión e intenta de nuevo.'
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
    if (err instanceof StaleSessionError) return staleOrLost()
    // No bloquea: si esto falla, revocar la sesión sigue siendo lo urgente.
    // Queda registrado porque el usuario creerá que apagó los avisos del
    // equipo perdido y hay que poder saber que no fue así.
    console.error('[auth] no se pudieron borrar las suscripciones push de todos los equipos', err)
  }
  if (!(await stillSameAccount(touch))) return staleOrLost()
  // La guarda se consulta justo antes de dar de baja: entre la comprobación anterior y la baja hay una espera al
  // service worker, y B podría entrar ahí (H-3 de la sexta pasada).
  await dropLocalPushSubscription(() => stillSameAccount(touch))
  if (!(await stillSameAccount(touch))) return staleOrLost()
  // `supabase-js` devuelve el error en vez de lanzarlo, y sin red NO cierra la sesión (H-1). Se lanza para que
  // `/perfil` avise y no navegue: quien pidió «perdí el teléfono» tiene que saber que no se revocó nada. También si el
  // servidor rechazó el cierre y aquí ya se salió (`global_sign_out_unconfirmed`, CAX-D-014).
  const { error } = await signOutEverywhere(getSupabaseBrowser(), touch.owner)
  if (error) {
    if (otherAccountIn(touch) && sessionOwner() !== null) return 'stale'
    throw error
  }
  return 'ok'
}
