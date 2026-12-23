import { createLogger } from '@tindivo/backend/shared'
import { DomainError } from '@tindivo/core'
import { z } from 'zod'
import { requireRole } from '@/lib/http/auth'
import { corsHeaders, handleOptions } from '@/lib/http/cors'
import { handleError, ok } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { sendOrderCreated } from '@/lib/inngest/client'
import { processPendingOutboxEvents } from '@/lib/outbox/processor'
import { createServiceClient } from '@/lib/supabase/service'

const log = createLogger({ module: 'business-validate' })

export const dynamic = 'force-dynamic'

const Schema = z.object({
  pass: z.boolean(),
  reason: z.string().trim().max(200).optional(),
  reasonCode: z
    .enum(['out_of_stock', 'closed', 'out_of_zone', 'invalid_proof', 'no_answer', 'other'])
    .optional(),
  /**
   * Tiempo de cocción elegido por la cajera. Lo usa `validate_order` cuando la
   * aprobación deja el pedido en `preparing`: comprobante verificado, o
   * aprobación telefónica de un contraentrega. Mismo rango que en
   * `order-transition.ts`.
   */
  prepTimeMinutes: z.number().int().min(1).max(120).optional(),
})

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/** El negocio valida (llamada OK) o rechaza un pedido en `validando`. */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { user } = await requireRole(req, 'business')
    const { id } = await params
    const body = Schema.parse(await req.json())
    const service = createServiceClient()
    // CAX-003: `validate_order` mira el estado antes que el dueño, así que un pedido ajeno daba su estado o un 403.
    // Aquí responde igual que uno inexistente, con el mismo texto de la función. Para el dueño no cambia nada.
    const { data: own, error: ownError } = await service
      .from('orders')
      .select('id,businesses!inner(user_id)')
      .eq('id', id)
      .eq('businesses.user_id', user.id)
      .maybeSingle()
    if (ownError) throw new Error(ownError.message)
    if (!own) throw new DomainError('Pedido no existe', 'not_found')
    const { data, error } = await service.rpc('validate_order', {
      p_order_id: id,
      p_actor_user_id: user.id,
      p_actor_role: 'business',
      p_pass: body.pass,
      p_reason: body.reason ?? undefined,
      p_reason_code: body.reasonCode ?? undefined,
      p_prep_time_minutes: body.prepTimeMinutes ?? undefined,
    })
    if (error) {
      if (error.code === 'P0002') throw new DomainError(error.message, 'not_found')
      if (error.code === 'P0001') throw new DomainError(error.message, 'forbidden')
      throw new Error(error.message)
    }

    const result = data as { ok?: boolean; status?: string }
    if (result?.status === 'pending_acceptance') {
      try {
        await sendOrderCreated({ orderId: id })
      } catch (err) {
        log.warn('timer_schedule_failed', { requestId, timer: 'order_created', error: err })
      }
    } else if (result?.status === 'awaiting_payment') {
      try {
        const { sendOrderPaymentTimeout } = await import('@/lib/inngest/client')
        await sendOrderPaymentTimeout({ orderId: id })
      } catch (err) {
        log.warn('timer_schedule_failed', { requestId, timer: 'payment_timeout', error: err })
      }
    } else if (result?.status === 'cancelled') {
      // El trigger trg_orders_outbox_events ya encoló atómicamente el evento order/proof-rejected-final en outbox_events
      processPendingOutboxEvents().catch((err: unknown) =>
        log.warn('outbox_dispatch_failed', { requestId, error: err }),
      )
    }

    return ok(data, { headers: corsHeaders(req) })
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
