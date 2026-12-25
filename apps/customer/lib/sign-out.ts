import { savedAccount, signOutEverywhere, signOutLocal } from '@tindivo/supabase'
import { dropLocalPushSubscription, unsubscribeFromPush } from '@tindivo/ui'
import { useActiveCourierOrdersStore } from './active-courier-orders'
import { useActiveOrdersStore } from './active-orders'
import { apiFor } from './api'
import { getSupabaseBrowser } from './supabase/client'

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
 * memoria) y devuelve `false`.
 */
export async function signOutDevice(
  cuenta: string | null = savedAccount(getSupabaseBrowser()),
): Promise<boolean> {
  const baja = await unsubscribeFromPush(
    (endpoint) =>
      apiFor(cuenta).request<void>('/push/subscriptions', { method: 'DELETE', body: { endpoint } }),
    async () => !entroOtra(cuenta),
  )
  // Un fallo de la baja NO impide salir: cerrar sesión tiene que funcionar
  // aunque no haya red. La fila que quede se recicla sola.
  if (baja === 'failed') {
    console.error('[auth] no se pudo dar de baja el push al cerrar sesión')
  }
  if (entroOtra(cuenta)) return false
  await signOutLocal(getSupabaseBrowser(), cuenta)
  if (entroOtra(cuenta)) return false
  soltarPedidos()
  return true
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
): Promise<boolean> {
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
  if (entroOtra(cuenta)) return false
  await signOutEverywhere(getSupabaseBrowser(), cuenta)
  if (entroOtra(cuenta)) return false
  soltarPedidos()
  return true
}
