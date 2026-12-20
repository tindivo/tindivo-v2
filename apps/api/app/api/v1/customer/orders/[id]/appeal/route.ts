import { createLogger } from '@tindivo/backend/shared'
import { CreateOrderAppealRequestSchema } from '@tindivo/contracts'
import { DomainError } from '@tindivo/core'
import { z } from 'zod'
import { requireRole } from '@/lib/http/auth'
import { handleOptions } from '@/lib/http/cors'
import { privateHeaders } from '@/lib/http/private-response'
import { handleError, ok } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { toCustomerAppealDto } from '@/lib/mappers/appeal'
import { processPendingOutboxEvents } from '@/lib/outbox/processor'
import { createServiceClient } from '@/lib/supabase/service'
import { createUserClient } from '@/lib/supabase/user'

const log = createLogger({ module: 'customer-appeal' })

export const dynamic = 'force-dynamic'

const OrderIdSchema = z.string().uuid()

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/**
 * GET: consulta el estado de la apelación del cliente.
 * Usa createUserClient(token) (RLS activa) + filtro explícito de customer_user_id
 * como doble barrera. Solo devuelve campos del CustomerAppealDto.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { token, user } = await requireRole(req, 'customer')
    const { id } = await params
    const orderId = OrderIdSchema.parse(id)

    const client = createUserClient(token)
    const { data, error } = await client
      .from('reports')
      .select(
        'id, order_id, appeal_status, refund_status, refund_amount, refund_completed_at, appeal_deadline, description, status, created_at, updated_at, refund_proof_path',
      )
      .eq('order_id', orderId)
      .eq('type', 'rejected_proof_disputed')
      .eq('customer_user_id', user.id)
      .maybeSingle()

    if (error) throw new Error(error.message)
    if (!data) throw new DomainError('Apelación no encontrada', 'not_found')

    // Generar URL firmada del comprobante de devolución si existe.
    // Se usa el cliente service-role porque el RLS de Storage no permite
    // que el cliente genere signed URLs directamente.
    let refundProofUrl: string | null = null
    if (data.refund_proof_path) {
      const service = createServiceClient()
      const { data: signed } = await service.storage
        .from('payment-proofs')
        .createSignedUrl(data.refund_proof_path, 3600)
      refundProofUrl = signed?.signedUrl ?? null
    }

    return ok(toCustomerAppealDto({ ...data, refundProofUrl }), { headers: privateHeaders(req) })
  } catch (err) {
    return handleError(err, requestId, req)
  }
}

/** El cliente apela el rechazo final de su comprobante de pago prepago. */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { token } = await requireRole(req, 'customer')
    const { id } = await params
    const body = CreateOrderAppealRequestSchema.parse(await req.json().catch(() => ({})))

    // Invocación a la RPC canónica de 2 parámetros usando el token JWT del cliente
    // El evento order/appeal.created se encola atómicamente en outbox_events dentro de la misma transacción SQL
    const client = createUserClient(token)
    const { data, error } = await client.rpc('create_appeal_report', {
      p_order_id: id,
      p_description: body.description ?? undefined,
    })

    if (error) {
      if (error.code === 'P0002') throw new DomainError(error.message, 'not_found')
      if (error.code === 'P0001') throw new DomainError(error.message, 'validation_error')
      throw new Error(error.message)
    }

    // Intentar despachar el outbox sin bloquear ni hacer fallar la respuesta HTTP del cliente
    processPendingOutboxEvents().catch((err: unknown) =>
      log.warn('outbox_dispatch_failed', { requestId, error: err }),
    )

    return ok(data, { headers: privateHeaders(req) })
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
