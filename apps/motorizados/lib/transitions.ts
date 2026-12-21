'use client'

import { ApiError } from '@tindivo/api-client'
import { api } from './api'
import { recordDiscardedDelivery } from './discarded-deliveries'
import {
  clearOptimistic,
  enqueue,
  peekAll,
  reconcileOptimistic,
  remove,
  setOptimistic,
} from './offline-queue'
import { sessionOwner } from './session-scope'
import { getSupabaseBrowser } from './supabase/client'

/**
 * De quién es lo que se encola: el dueño ya resuelto o, si aún no lo está, el
 * `user.id` de la sesión de Supabase en este momento. `null`: no hay sesión.
 */
async function queueOwner(): Promise<string | null> {
  const known = sessionOwner()
  if (known) return known
  try {
    const { data } = await getSupabaseBrowser().auth.getSession()
    return data.session?.user.id ?? null
  } catch {
    return null
  }
}

/** Estado destino optimista por acción (para pintar la UI sin red). */
const NEXT_STATUS: Record<string, string> = {
  arrived: 'waiting_at_restaurant',
  pickup: 'picked_up',
  deliver: 'delivered',
  no_show: 'cancelled',
}

/**
 * Acciones que NO se encolan aunque no haya red.
 *
 * `take` es la única transición que COMPITE: dos motorizados pueden ir a por el
 * mismo pedido y solo uno se lo lleva. Encolarla y pintar el avance optimista le
 * promete un viaje que quizá ya tiene dueño, y el desengaño no llega al volver
 * la conexión sino minutos después, en el local. Sin red no se toma: se dice, y
 * quien lo intentó vuelve a intentarlo.
 *
 * El motivo es de la ACCIÓN, no de la pantalla, así que vale igual para el
 * gesto de la bandeja y para el botón de la ficha.
 */
const NEVER_QUEUED = new Set(['take'])

/**
 * Postea una transición. Si falla por RED (no por validación del servidor),
 * la encola con su Idempotency-Key y devuelve 'queued' — la UI avanza optimista.
 * Los ApiError (4xx/5xx) se relanzan: son errores reales del dominio, y las
 * acciones de `NEVER_QUEUED` relanzan también los fallos de red.
 *
 * `meta.shortId` viaja con el item encolado para poder nombrar el pedido si al reconectar el servidor lo niega.
 */
export async function postTransition(
  orderId: string,
  action: string,
  params: Record<string, unknown> = {},
  meta: { shortId?: string } = {},
): Promise<'ok' | 'queued'> {
  const key = crypto.randomUUID()
  try {
    await api.post(`/driver/orders/${orderId}/transition`, { action, ...params }, key)
    const owner = sessionOwner()
    if (owner) clearOptimistic(orderId, owner)
    return 'ok'
  } catch (err) {
    if (err instanceof ApiError) throw err
    if (NEVER_QUEUED.has(action)) throw err
    // De quién es: solo se reenvía con su sesión y, si el servidor la niega, el
    // aviso es suyo (D-005). Sin dueño no se encola: sin sesión no hay a nombre
    // de quién reenviarla, y se dice como cualquier fallo de red.
    const owner = await queueOwner()
    if (!owner) throw err
    enqueue({
      key,
      orderId,
      action,
      params,
      ts: Date.now(),
      ...(meta.shortId ? { shortId: meta.shortId } : {}),
      ownerId: owner,
    })
    const next = NEXT_STATUS[action]
    if (next) setOptimistic(orderId, next, owner)
    return 'queued'
  }
}

let flushing = false

/**
 * Reintenta la cola en orden FIFO. Un 4xx/5xx descarta el item (ya aplicado o
 * inválido); otro fallo de red detiene el flush hasta el próximo 'online'.
 *
 * Una ENTREGA descartada no se pierde en silencio: queda apuntada con el texto
 * del servidor (`discarded-deliveries.ts`) y el motorizado ve un aviso hasta que
 * lo cierra. El pedido sigue abierto en el servidor y alguien tiene que saberlo.
 *
 * SOLO SE REENVÍA LO DEL DUEÑO DE LA SESIÓN. `api` firma con el JWT de la sesión
 * vigente: lo que encoló A, enviado con B dentro, saldría a nombre de B.
 *
 * - Sin sesión no se envía nada.
 * - Lo de otra cuenta se queda en la cola, sin enviarse ni borrarse, hasta que
 *   esa cuenta vuelva a entrar.
 * - Lo encolado por la versión anterior (sin `ownerId`) no se envía con ninguna
 *   sesión y TAMPOCO se descarta: el aviso de una entrega descartada solo lo ve
 *   su dueño, y uno sin dueño no lo vería nadie, así que descartarlo «con aviso»
 *   sería perderlo en silencio. Se queda, y sin retener su optimista
 *   (`reconcileOptimistic`): el pedido se ve como está en el servidor y quien lo
 *   llevaba puede volver a registrar la acción.
 * - Si la sesión cambia a media cola, se para: lo que falta no sale con la nueva.
 */
export async function flushQueue(): Promise<void> {
  if (flushing) return
  const owner = sessionOwner()
  if (owner == null) return
  flushing = true
  try {
    for (const item of peekAll()) {
      if (item.ownerId !== owner) continue
      if (sessionOwner() !== owner) break
      try {
        await api.post(
          `/driver/orders/${item.orderId}/transition`,
          { action: item.action, ...item.params },
          item.key,
        )
        remove(item.key)
        clearOptimistic(item.orderId, owner)
      } catch (err) {
        if (err instanceof ApiError) {
          // El servidor lo rechazó (o ya se aplicó en un intento previo): descartar.
          // El aviso de una entrega va ANTES de retirarla de la cola, y queda en
          // memoria aunque no se pueda guardar (D-004). Es de quien la encoló, no
          // de quien tenga la sesión cuando llega la respuesta (D-005).
          if (item.action === 'deliver') {
            recordDiscardedDelivery({
              key: item.key,
              orderId: item.orderId,
              shortId: item.shortId ?? null,
              detail: err.problem.detail ?? err.message,
              at: Date.now(),
              ownerId: item.ownerId,
            })
          }
          remove(item.key)
          clearOptimistic(item.orderId, owner)
          continue
        }
        break // sigue sin red: reintentar en el próximo intento
      }
    }
  } finally {
    // Última red: si quedó algún optimista sin transición detrás, fuera. Sin
    // esto el pedido se vuelve invisible en el board de forma permanente.
    reconcileOptimistic()
    flushing = false
  }
}
