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
import { UUID_RE } from '@/lib/http/uuid'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/**
 * Reconcilia un intento de creación: ¿esta `Idempotency-Key` ya creó un pedido
 * de este cliente? Sirve cuando se perdió la respuesta del POST (red, 5xx,
 * proceso muerto) y la app no sabe si el pedido existe. `creation_idempotency`
 * se escribe en la MISMA transacción que el pedido (0251): una fila vigente
 * prueba que existe, y su ausencia prueba que esa clave aún no creó nada.
 *
 * Todo se filtra por el usuario del token: la clave de otro cliente es
 * indistinguible de una que no existe. Solo restaurantes (`create_order`).
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ key: string }> },
): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { user } = await requireRole(req, 'customer')
    const { key } = await params
    if (!isIdempotencyKey(key)) {
      return problem('validation_error', {
        detail: 'La clave del intento debe ser un UUID',
        requestId,
        headers: corsHeaders(req),
      })
    }
    const service = createServiceClient()
    const headers = privateHeaders(req)
    let record: Awaited<ReturnType<typeof readCreationRecord>>
    try {
      record = await readCreationRecord(service, {
        userId: user.id,
        scope: 'create_order',
        key,
      })
    } catch (err) {
      // No se pudo leer el registro: no se sabe si el pedido existe. Nunca `not_found`.
      if (err instanceof CreationRecordReadError) {
        return ok({ state: 'unknown', order: null }, { headers })
      }
      throw err
    }
    if (!record) return ok({ state: 'not_found', order: null }, { headers })
    if (record.state === 'reserved') return ok({ state: 'unknown', order: null }, { headers })
    // Legada `completed` con respuesta de error: la clave está consumida pero el pedido no
    // se creó (o no se sabe). La tabla nueva no tiene `responseStatus` y siempre prueba creación.
    if (
      record.responseStatus !== undefined &&
      !(
        record.responseStatus !== null &&
        record.responseStatus >= 200 &&
        record.responseStatus <= 299
      )
    ) {
      return ok({ state: 'unknown', order: null }, { headers })
    }

    const saved = (record.response ?? {}) as { id?: unknown; shortId?: unknown }
    let id = typeof saved.id === 'string' ? saved.id : (record.resourceId ?? null)
    let shortId = typeof saved.shortId === 'string' ? saved.shortId : null
    if (id && !UUID_RE.test(id)) id = null
    let status: string | undefined
    if (id) {
      // El estado de AHORA (y el código corto, si la respuesta guardada no lo trae) sale del pedido,
      // siempre del cliente del token. Sin poder leerlo, `status` no se manda: nunca se supone uno.
      const { data: order } = await service
        .from('orders')
        .select('short_id,status')
        .eq('id', id)
        .eq('customer_user_id', user.id)
        .maybeSingle()
      shortId = shortId ?? order?.short_id ?? null
      status = order?.status
    }
    return ok(
      {
        state: 'created',
        order: id && shortId ? { id, shortId, ...(status ? { status } : {}) } : null,
      },
      { headers },
    )
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
