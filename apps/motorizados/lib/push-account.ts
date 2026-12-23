'use client'

import { dropLocalPushSubscription } from '@tindivo/ui'
import { sessionAccount, sessionOwner } from './session-scope'
import { getSupabaseBrowser } from './supabase/client'

/**
 * La cuenta que inició una operación de push (CAX-D-009). La suscripción del navegador es una sola para todo el
 * teléfono, y las operaciones siguen vivas aunque su pantalla ya no esté: cada una comprueba, justo antes de enviar o
 * de tocar la suscripción, que la cuenta que la empezó sigue dentro (`tokenOf`).
 */
export interface PushAccount {
  readonly userId: string
  readonly account: number
}

/** La cuenta que está saliendo (`sessionAccount`). */
let leaving: { account: number } | null = null
/** Un cierre que no responde nunca no deja a la cuenta sin avisos. Más que lo que tarda uno lento. */
const MAX_HOLD_MS = 60_000

/**
 * «Cerrar sesión» lo llama ANTES de la baja del push: desde ahí, ningún sondeo da de alta a esa cuenta, en ninguna de
 * las pantallas que montan `usePushSubscription` (la barra superior y `/perfil`).
 *
 * - `release`: la salida falló y la cuenta sigue dentro.
 * - `signedOut`: salió. El freno no se suelta: es de esa cuenta y no de la que entre. Si ya había vencido, un sondeo
 *   pudo reponer la suscripción de quien se fue: se da de baja en el navegador, salvo que ya haya otra cuenta dentro.
 */
export function holdPushSignup(): { release: () => void; signedOut: () => void } {
  const hold = { account: sessionAccount() }
  leaving = hold
  const release = () => {
    clearTimeout(timer)
    if (leaving === hold) leaving = null
  }
  const timer = setTimeout(release, MAX_HOLD_MS)
  const signedOut = () => {
    if (leaving === hold) return
    void dropLocalPushSubscription(
      async () => sessionOwner() === null || sessionAccount() === hold.account,
    )
  }
  return { release, signedOut }
}

/** La cuenta vigente al llamar, o `null` si no hay sesión o está cambiando. */
export async function readPushAccount(): Promise<PushAccount | null> {
  // Antes del primer `await`: es la cuenta de quien pulsó, no la que haya cuando se lea la sesión.
  const account = sessionAccount()
  const owner = sessionOwner()
  const { data } = await getSupabaseBrowser().auth.getSession()
  const userId = data.session?.user.id
  if (!userId || sessionAccount() !== account || (owner != null && owner !== userId)) return null
  return { userId, account }
}

/**
 * El token de esa cuenta, o `null` si ya no es la que está dentro o está saliendo. Se compara la cuenta y no la época:
 * al arrancar, el dueño se conoce un instante después que la sesión, y eso no es otra cuenta.
 */
export async function tokenOf(who: PushAccount): Promise<string | null> {
  const { data } = await getSupabaseBrowser().auth.getSession()
  if (who.account === leaving?.account) return null
  if (sessionAccount() !== who.account || data.session?.user.id !== who.userId) return null
  return data.session.access_token
}

/** Más que las dos peticiones de una operación. Un service worker o una sesión que no responden no bloquean el resto. */
const MAX_TURN_MS = 35_000

let tail: Promise<unknown> = Promise.resolve()

/**
 * Las operaciones de push de esta pestaña van de una en una. Un alta de A que ya salió puede llegar al servidor después
 * de que B compruebe si la suscripción es suya: esperándola, B pregunta cuando la respuesta ya es definitiva y se
 * vuelve a dar de alta. Lo que se espera sin plazo (el service worker) va FUERA del turno.
 *
 * `maxWaitMs`: cuánto esperar a las anteriores antes de empezar igualmente. Las siguientes esperan a todas.
 */
export function inPushTurn<T>(work: () => Promise<T>, maxWaitMs = MAX_TURN_MS): Promise<T> {
  const before = tail
  // En un objeto: devolver la promesa tal cual haría que `started` esperase a que la operación termine.
  const started = settledWithin(before, maxWaitMs).then(() => ({ done: work() }))
  tail = Promise.all([before, started.then(({ done }) => settledWithin(done, MAX_TURN_MS))])
  return started.then(({ done }) => done)
}

function settledWithin(done: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    const end = () => {
      clearTimeout(timer)
      resolve()
    }
    done.then(end, end)
  })
}
