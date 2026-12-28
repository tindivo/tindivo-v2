import { z } from 'zod'
import { OrderStatusSchema } from './enums'

/**
 * GET /business/orders/attempts/{key}: ¿qué hizo esta `Idempotency-Key` de `POST /business/orders`?
 *
 * - `created`: creó el pedido de `order`. Con `order` null existe igual: no se pudo leer cuál es.
 * - `notice`: solo recibió el aviso de un posible repetido (409 con `previousShortId`). No creó nada ni lo creará.
 * - `not_found`: no hay rastro HOY. No prueba que no entrara: la petición puede seguir en camino, pudo recibirla la API
 *   anterior a la `0311`, que no guardaba la clave, o ya pasó la retención (7 días).
 * - `unknown`: no se pudo leer. Nunca se trata como `not_found`.
 */
export const ManualOrderAttemptStateSchema = z.enum(['created', 'notice', 'not_found', 'unknown'])
export type ManualOrderAttemptState = z.infer<typeof ManualOrderAttemptStateSchema>

export const ManualOrderAttemptSchema = z.object({
  state: ManualOrderAttemptStateSchema,
  order: z
    .object({
      id: z.string().uuid(),
      shortId: z.string(),
      /** El de AHORA. Ausente si no se pudo leer: no se supone ninguno. */
      status: OrderStatusSchema.optional(),
    })
    .nullable(),
})
export type ManualOrderAttempt = z.infer<typeof ManualOrderAttemptSchema>
