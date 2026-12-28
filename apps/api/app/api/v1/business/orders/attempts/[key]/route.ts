import type { ManualOrderAttempt } from '@tindivo/contracts'
import { requireRole } from '@/lib/http/auth'
import { corsHeaders, handleOptions } from '@/lib/http/cors'
import {
  CreationRecordReadError,
  isIdempotencyKey,
  readCreationRecord,
} from '@/lib/http/idempotency'
import { privateHeaders } from '@/lib/http/private-response'
import { handleError, ok, problem } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/**
 * ¿Qué hizo esta `Idempotency-Key` de `POST /business/orders`? El panel lo pregunta cuando se perdió la respuesta, antes
 * de enviar otra cosa (CAX-D-006). La fila de `creation_idempotency` se escribe en la MISMA transacción que el pedido
 * (0311). Los estados, en `ManualOrderAttemptSchema`.
 *
 * Todo se filtra por el usuario del token: la clave de otro negocio es indistinguible de una que no existe.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ key: string }> },
): Promise<Response> {
  const requestId = getRequestId(req)
  const answer = (data: ManualOrderAttempt) => ok(data, { headers: privateHeaders(req) })
  try {
    const { user } = await requireRole(req, 'business')
    const { key } = await params
    if (!isIdempotencyKey(key)) {
      return problem('validation_error', {
        detail: 'La clave del intento debe ser un UUID',
        requestId,
        headers: corsHeaders(req),
      })
    }
    const service = createServiceClient()
    let record: Awaited<ReturnType<typeof readCreationRecord>>
    try {
      record = await readCreationRecord(service, {
        userId: user.id,
        scope: 'create_manual_order',
        key,
      })
    } catch (err) {
      if (err instanceof CreationRecordReadError) return answer({ state: 'unknown', order: null })
      throw err
    }
    if (!record) return answer({ state: 'not_found', order: null })
    // Este canal nunca escribió en la tabla antigua: una reserva suya no dice nada.
    if (record.state === 'reserved') return answer({ state: 'unknown', order: null })

    const saved = (record.response ?? {}) as { shortId?: unknown; notice?: unknown }
    // Ahí `resource_id` es el pedido del que se avisó, no uno que creara esta clave.
    if (saved.notice !== undefined) return answer({ state: 'notice', order: null })
    if (!record.resourceId) return answer({ state: 'created', order: null })

    const { data: order } = await service
      .from('orders')
      .select('short_id,status,businesses!inner(user_id)')
      .eq('id', record.resourceId)
      .eq('businesses.user_id', user.id)
      .maybeSingle()
    const shortId = order?.short_id ?? (typeof saved.shortId === 'string' ? saved.shortId : null)
    return answer({
      state: 'created',
      order: shortId
        ? { id: record.resourceId, shortId, ...(order ? { status: order.status } : {}) }
        : null,
    })
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
