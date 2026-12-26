import { savedAccount, signOutEverywhere, signOutLocal } from '@tindivo/supabase'
import { dropLocalPushSubscription, holdPush, unsubscribeFromPush } from '@tindivo/ui'
import { useActiveCourierOrdersStore } from './active-courier-orders'
import { useActiveOrdersStore } from './active-orders'
import { apiFor } from './api'
import { getSupabaseBrowser } from './supabase/client'

/**
 * `error`: la sesión sigue abierta (sin red, un fallo del servidor, o no contestó a tiempo). Quien pulsó NO ha salido, y
 * se le dice.
 * `stale`: mientras se cerraba entró otra cuenta en este navegador; no se toca nada suyo.
 */
export type SignOutResult = 'ok' | 'error' | 'stale'

export const SIGN_OUT_ERROR =
  'No pudimos cerrar tu sesión. Revisa tu internet e inténtalo de nuevo.'

/** Lo más que se espera una salida entera. Ni auth-js ni el navegador ponen un plazo razonable a `/logout`. */
const PLAZO_MS = 30_000

/** La sesión del navegador es una sola para todas las pestañas. ¿Entró otra cuenta que la que está saliendo? */
function entroOtra(cuenta: string | null): boolean {
  const ahora = savedAccount(getSupabaseBrowser())
  return ahora !== null && ahora !== cuenta
}

/**
 * El store de pedidos activos sobrevive al logout (es memoria del módulo, no del árbol de React): sin esto el badge de
 * la BottomNav seguiría mostrando los pedidos del que salió a quien entre después en el mismo navegador.
 */
function soltarPedidos(): void {
  useActiveOrdersStore.getState().reset()
  useActiveCourierOrdersStore.getState().reset()
}

/**
 * La baja de los avisos y después el cierre, con un plazo para todo. Nunca lanza.
 *
 * Con un error, manda si la sesión sigue guardada: auth-js la conserva sin red o con un 5xx, y la borra si el servidor
 * ya no la conocía (eso es haber salido de ESTE aparato). `todas`: los demás solo se cierran con una sesión que el
 * servidor acepte. Sin ella es `error`, aunque la de aquí ya no esté.
 *
 * Mientras dura, ninguna pestaña repone los avisos de quien se va; si no sale, los recupera `PushManager` (D-R2-5).
 */
async function salir(
  cuenta: string | null,
  baja: () => Promise<unknown>,
  cierre: () => Promise<{ error: unknown }>,
  todas = false,
): Promise<SignOutResult> {
  // La primera lectura, antes que la del freno: una renovación con un 500 borra la sesión de aquí sin haber cerrado
  // ninguna, y quien lea después solo ve que no hay.
  const primera = todas ? getSupabaseBrowser().auth.getSession() : null
  // Antes de la baja y de la primera espera.
  const freno = holdPush(
    cuenta,
    async () => (await getSupabaseBrowser().auth.getSession()).data.session,
    () => !entroOtra(cuenta),
  )
  let vencido = false
  const intentar = async (): Promise<SignOutResult> => {
    if (primera) {
      const { session } = (await primera).data
      if (entroOtra(cuenta)) return 'stale'
      // Se pregunta antes: auth-js se calla el 401, 403 o 404 de `/logout` y lo da por cerrado. Con el token ya leído,
      // para no preguntar nunca por la sesión de otra cuenta.
      const vale = session && !(await getSupabaseBrowser().auth.getUser(session.access_token)).error
      if (entroOtra(cuenta)) return 'stale'
      if (!vale || vencido) return 'error'
    }
    await baja()
    if (entroOtra(cuenta)) return 'stale'
    // Ya se dijo que no se pudo: cerrarla ahora la sacaría sin avisar.
    if (vencido) return 'error'
    // Se cerró en otra pestaña durante la baja: ya no hay con qué cerrar las demás.
    if (todas && savedAccount(getSupabaseBrowser()) === null) return 'error'
    const { error } = await cierre().catch((e: unknown) => ({
      error: e ?? new Error('sin motivo'),
    }))
    if (entroOtra(cuenta)) return 'stale'
    if (error && (todas || savedAccount(getSupabaseBrowser()) !== null)) {
      console.error('[auth] no se pudo cerrar la sesión', error)
      return 'error'
    }
    soltarPedidos()
    return 'ok'
  }
  const intento = intentar().catch((): SignOutResult => 'error')
  let reloj: ReturnType<typeof setTimeout> | undefined
  const plazo = new Promise<SignOutResult>((resolve) => {
    reloj = setTimeout(() => {
      vencido = true
      resolve(entroOtra(cuenta) ? 'stale' : 'error')
    }, PLAZO_MS)
  })
  const resultado = await Promise.race([intento, plazo])
  clearTimeout(reloj)
  // Con `stale` no se hace nada: el freno era de la sesión que se fue.
  if (resultado === 'ok') freno.signedOut()
  if (resultado === 'error') freno.release()
  // El servidor contestó pasado el plazo y la cerró: los avisos que se recuperaron se sueltan.
  if (vencido) void intento.then((tarde) => tarde === 'ok' && freno.signedOut())
  return resultado
}

/**
 * Salida de sesión del cliente: desengancha el dispositivo de los avisos y
 * cierra SU sesión, sin tocar las de los demás dispositivos de la persona.
 *
 * El orden no es negociable: `DELETE /push/subscriptions` va autenticado, así
 * que después del `signOutLocal` ya no hay JWT con el que borrar la fila y el
 * teléfono seguiría recibiendo el estado de pedidos ajenos.
 *
 * OJO: esto es para el botón «cerrar sesión» de /cuenta, donde HAY sesión. Las
 * limpiezas de sesión obsoleta (`host.tsx`, `use-checkout-auth.ts`) NO deben
 * pasar por aquí: ahí la sesión ya no vale, el DELETE se iría en un 401 y lo
 * único que hace falta es el `signOutLocal`.
 *
 * `cuenta` es quien sale, fijada antes de la primera espera: la que enseña la pantalla o, si no se dice, la que tiene la
 * sesión al llamar. Si entretanto entró otra en este navegador, no se toca nada suyo (sesión, avisos ni pedidos en
 * memoria).
 */
export async function signOutDevice(
  cuenta: string | null = savedAccount(getSupabaseBrowser()),
): Promise<SignOutResult> {
  const baja = async () => {
    const quedo = await unsubscribeFromPush(
      (endpoint) =>
        apiFor(cuenta).request<void>('/push/subscriptions', {
          method: 'DELETE',
          body: { endpoint },
        }),
      async () => !entroOtra(cuenta),
    )
    // Un fallo de la baja NO impide salir: si se puede cerrar la sesión, se
    // cierra. La fila que quede se recicla sola.
    if (quedo === 'failed') {
      console.error('[auth] no se pudo dar de baja el push al cerrar sesión')
    }
  }
  return salir(cuenta, baja, () => signOutLocal(getSupabaseBrowser(), cuenta))
}

/**
 * Cierra la sesión en TODOS los dispositivos y borra TODAS las suscripciones
 * push de la persona. Para cuando se pierde el teléfono.
 *
 * Revocar solo las sesiones no basta: el equipo perdido dejaría de poder abrir
 * la app pero seguiría recibiendo notificaciones del estado de los pedidos, con
 * la dirección de entrega en la vista previa.
 *
 * `cuenta` y lo que devuelve, como en `signOutDevice`.
 */
export async function signOutEverywhereDevice(
  cuenta: string | null = savedAccount(getSupabaseBrowser()),
): Promise<SignOutResult> {
  const baja = async () => {
    try {
      await apiFor(cuenta).request<void>('/push/subscriptions', {
        method: 'DELETE',
        body: { all: true },
      })
    } catch (err) {
      // No bloquea: revocar la sesión sigue siendo lo urgente. Se registra porque
      // la persona creerá que apagó los avisos del equipo perdido.
      console.error('[auth] no se pudieron borrar las suscripciones push de todos los equipos', err)
    }
    await dropLocalPushSubscription(async () => !entroOtra(cuenta))
  }
  return salir(cuenta, baja, () => signOutEverywhere(getSupabaseBrowser(), cuenta), true)
}
