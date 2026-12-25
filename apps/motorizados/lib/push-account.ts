'use client'

import { holdPush, isPushHeld, type PushHold } from '@tindivo/ui'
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

/**
 * «Cerrar sesión» lo llama ANTES de la baja del push: desde ahí, ningún sondeo da de alta a esa cuenta, en ninguna
 * pantalla ni en ninguna otra pestaña (`tokenOf`, D-R2-5).
 */
export function holdPushSignup(): PushHold {
  const account = sessionAccount()
  return holdPush(
    sessionOwner(),
    async () => (await getSupabaseBrowser().auth.getSession()).data.session,
    () => sessionOwner() === null || sessionAccount() === account,
  )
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
  if (sessionAccount() !== who.account || data.session?.user.id !== who.userId) return null
  return isPushHeld(data.session) ? null : data.session.access_token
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
