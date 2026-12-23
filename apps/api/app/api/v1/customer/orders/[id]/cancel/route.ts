import { DomainError } from '@tindivo/core'
import { requireRole } from '@/lib/http/auth'
import { handleOptions } from '@/lib/http/cors'
import { privateHeaders } from '@/lib/http/private-response'
import { handleError, ok } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/**
 * Cancelación por el cliente. Solo el dueño y solo dentro de la ventana
 * (`validando`/`pending_acceptance`): una vez aceptado por el negocio, ya no se puede.
 * El RPC valida la propiedad y el estado bajo FOR UPDATE.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { user } = await requireRole(req, 'customer')
    const { id } = await params
    const service = createServiceClient()
    // CAX-003: la función distingue un pedido ajeno (P0001) de uno inexistente (P0002). Aquí responden igual, con el
    // mismo texto. Para el dueño no cambia nada.
    const { data: own, error: ownError } = await service
      .from('orders')
      .select('id')
      .eq('id', id)
      .eq('customer_user_id', user.id)
      .maybeSingle()
    if (ownError) throw new Error(ownError.message)
    if (!own) throw new DomainError('Pedido no existe', 'not_found')
    const { data, error } = await service.rpc('cancel_customer_order', {
      p_order_id: id,
      p_customer_user_id: user.id,
    })
    if (error) {
      if (error.code === 'P0002') throw new DomainError(error.message, 'not_found')
      if (error.code === 'P0001') throw new DomainError(error.message, 'order_not_cancellable')
      throw new Error(error.message)
    }
    return ok(data, { headers: privateHeaders(req) })
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
