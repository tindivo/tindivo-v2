import { createLogger } from '@tindivo/backend/shared'
import {
  CANCEL_REASON_DETAILS,
  type CancelReasonDetail,
  CancelReasonDetailSchema,
  DistanceBandSchema,
  PaymentRealSchema,
  type UserRole,
} from '@tindivo/contracts'
import { DomainError } from '@tindivo/core'
import { z } from 'zod'
import { createServiceClient } from '../supabase/service'
import { requireRole } from './auth'
import { corsHeaders } from './cors'
import { handleError, ok } from './problem'
import { getRequestId } from './request-id'

const log = createLogger({ module: 'order-transition' })

const REJECTION_CODES = [
  'out_of_stock',
  'closed',
  'out_of_zone',
  'invalid_proof',
  'no_answer',
  'other',
] as const

const TransitionSchema = z
  .object({
    action: z.string().min(1),
    prepTimeMinutes: z.number().int().min(1).max(120).optional(),
    band: DistanceBandSchema.optional(),
    /** Backpack slots declared at pickup (clamped 1-3 server-side too). */
    slots: z.number().int().min(1).max(3).optional(),
    paymentReal: PaymentRealSchema.optional(),
    /**
     * Cobro REAL de la entrega (0140). El cliente puede pagar distinto de lo
     * planeado, y estos tres son lo que define lo que de verdad pasó.
     *
     * AQUÍ SOLO SE VALIDA LA FORMA. Que las partes sumen el pedido y que el
     * billete cubra el efectivo lo comprueba `advance_order`, dentro de la
     * misma transacción que cambia el estado: es dinero, y un cliente que se
     * salte esta capa no puede colar un descuadre.
     */
    cashAmount: z.number().nonnegative().max(10_000).optional(),
    yapeAmount: z.number().nonnegative().max(10_000).optional(),
    clientPaysWith: z.number().nonnegative().max(10_000).optional(),
    reason: z.string().max(200).optional(),
    cancelReasonDetail: CancelReasonDetailSchema.optional(),
    reasonCode: z.enum(REJECTION_CODES).optional(),
    reasonText: z.string().max(300).optional(),
    // Nullable, no solo opcional: cuando el motorizado deniega el permiso de
    // GPS o el fix tarda más de 5s, el front manda `null` explícito (no omite
    // la clave). Con `.optional()` a secas eso era un 422 y la llegada no se
    // registraba — que es justo el caso en el que más falta hace.
    lat: z.number().nullable().optional(),
    lng: z.number().nullable().optional(),
    accuracy_m: z.number().nullable().optional(),
    /**
     * Solo `release`: lo que el motorizado veía al tocar (D-R2-3). `advance_order` rechaza un «soltar» que llega
     * después de su «Llegué», o de haberlo soltado y vuelto a tomar. Opcionales: una app anterior no los manda.
     */
    expectedStatus: z.enum(['heading_to_restaurant', 'waiting_at_restaurant']).optional(),
    expectedHeadingAt: z.iso.datetime({ offset: true }).optional(),
  })
  .transform((val) => {
    if (val.action === 'cancel') {
      let detail = val.cancelReasonDetail
      if (!detail && val.reasonCode) {
        if ((CANCEL_REASON_DETAILS as readonly string[]).includes(val.reasonCode)) {
          detail = val.reasonCode as CancelReasonDetail
        }
      }
      if (!detail) {
        detail = 'other'
      }
      return { ...val, cancelReasonDetail: detail }
    }
    return val
  })
  .superRefine((val, ctx) => {
    if (val.action === 'cancel' && (val.reason === 'business_cancelled' || !val.reason)) {
      if (!val.cancelReasonDetail) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Motivo detallado de cancelación es obligatorio para cancelaciones de negocio',
          path: ['cancelReasonDetail'],
        })
      }
    }
  })

/** Lógica compartida de transición de pedido para negocio y motorizado. */
export async function handleOrderTransition(
  req: Request,
  role: UserRole,
  orderId: string,
): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { user } = await requireRole(req, role)
    const body = TransitionSchema.parse(await req.json())
    const service = createServiceClient()
    const { data, error } = await service.rpc('advance_order', {
      p_order_id: orderId,
      p_actor_user_id: user.id,
      p_actor_role: role,
      p_action: body.action,
      p_params: {
        prepTimeMinutes: body.prepTimeMinutes,
        band: body.band,
        slots: body.slots,
        paymentReal: body.paymentReal,
        cashAmount: body.cashAmount,
        yapeAmount: body.yapeAmount,
        clientPaysWith: body.clientPaysWith,
        reason: body.reason,
        cancelReasonDetail: body.cancelReasonDetail,
        reasonCode: body.reasonCode,
        reasonText: body.reasonText,
        lat: body.lat,
        lng: body.lng,
        accuracy_m: body.accuracy_m,
        expectedStatus: body.expectedStatus,
        expectedHeadingAt: body.expectedHeadingAt,
      },
    })
    if (error) {
      if (error.code === 'P0002') throw new DomainError(error.message, 'not_found')
      if (error.code === 'P0001') throw new DomainError(error.message, 'invalid_state_transition')
      throw new Error(error.message)
    }

    const result = data as { status?: string }
    if (body.action === 'accept' && result?.status === 'awaiting_payment') {
      try {
        const { sendOrderPaymentTimeout } = await import('../inngest/client')
        await sendOrderPaymentTimeout({ orderId })
      } catch (err) {
        log.warn('timer_schedule_failed', { requestId, error: err })
      }
    }

    return ok(data, { headers: corsHeaders(req) })
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
