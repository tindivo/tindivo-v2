import {
  canConfirmDeliveryPayment,
  isSinglePayment,
  prepayProofState,
  prepayTotalText,
} from '@tindivo/backend/ordering'
import { DomainError } from '@tindivo/core'
import { requireRole } from '@/lib/http/auth'
import { handleOptions } from '@/lib/http/cors'
import { privateHeaders } from '@/lib/http/private-response'
import { handleError, ok } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { PAYMENT_QR_COLUMNS, toPaymentQrViews } from '@/lib/mappers/payment-qr'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/**
 * Datos para que el cliente prepague: Yape del negocio + monto. Solo el dueño del pedido.
 *
 * En el pago único la cuenta solo sale si el negocio puede confirmar el ingreso ahora mismo. Con la confirmación
 * apagada o la base revertida, el cliente transferiría, nadie lo podría confirmar y el motorizado lo cobraría otra vez
 * (CAX-A2-005).
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { user } = await requireRole(req, 'customer')
    const { id } = await params
    const service = createServiceClient()
    const { data: order } = await service
      .from('orders')
      .select(
        'order_amount,delivery_fee,order_amount_text:order_amount::text,delivery_fee_text:delivery_fee::text,business_id,customer_user_id,status,comprobante_prepago_url,proof_attempt,updated_at,payment_intent,delivery_method,payment_proof_status,payment_verified_at',
      )
      .eq('id', id)
      .maybeSingle()
    if (!order || order.customer_user_id !== user.id)
      throw new DomainError('Pedido no encontrado', 'not_found')
    const asksIfConfirmable = isSinglePayment(order) && order.payment_verified_at === null
    const [{ data: biz }, { data: qrRows }, confirmable] = await Promise.all([
      service
        .from('businesses')
        .select('name,yape_number,plin_number,default_payment_qr_slot')
        .eq('id', order.business_id)
        .single(),
      service
        .from('business_payment_qrs')
        .select(PAYMENT_QR_COLUMNS)
        .eq('business_id', order.business_id),
      asksIfConfirmable ? canConfirmDeliveryPayment(service) : true,
    ])
    // El negocio puede tener dos cuentas dadas de alta (0184), pero al cliente
    // solo le va la principal. El repuesto es para la puerta: si el QR impreso
    // no escanea, el motorizado necesita otra vía en el acto. Prepagando desde
    // casa no existe esa urgencia, y sí el riesgo de que el cliente pague a la
    // cuenta contra la que la cajera no está conciliando.
    const paymentQr = confirmable
      ? (toPaymentQrViews(qrRows, biz?.default_payment_qr_slot ?? 1)[0] ?? null)
      : null
    return ok(
      {
        businessName: biz?.name ?? '',
        // Se mantiene por compatibilidad: es el número del método principal, y
        // solo cae a las columnas sueltas del negocio si no hay ninguno dado
        // de alta todavía.
        yapeNumber: confirmable
          ? (paymentQr?.accountNumber ?? biz?.yape_number ?? biz?.plin_number ?? null)
          : null,
        qrUrl: paymentQr?.qrUrl ?? null,
        paymentQr,
        // `total` sigue siendo número por compatibilidad (invariante 13 lo prohíbe en campos
        // nuevos); el código nuevo lee `totalText`, que se suma en céntimos enteros desde el
        // texto decimal de la base (`numeric::text`), sin pasar el dinero por coma flotante.
        total: Number(order.order_amount) + Number(order.delivery_fee),
        totalText: prepayTotalText(order.order_amount_text, order.delivery_fee_text),
        currency: 'PEN' as const,
        status: order.status,
        hasProof: Boolean(order.comprobante_prepago_url),
        proofAttempt: order.proof_attempt ?? 0,
        comprobantePrepagoUrl: order.comprobante_prepago_url ?? null,
        awaitingPaymentAt: order.updated_at ?? null,
        ...prepayProofState(order, confirmable),
      },
      { headers: privateHeaders(req) },
    )
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
