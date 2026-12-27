import { BLACKLISTED_PHONES, DeliveryMethodSchema, PaymentIntentSchema } from '@tindivo/contracts'
import { DomainError } from '@tindivo/core'
import { z } from 'zod'
import { requireRole } from '@/lib/http/auth'
import { corsHeaders, handleOptions } from '@/lib/http/cors'
import { sha256Hex } from '@/lib/http/hash'
import { createManualOrderIdempotently, isIdempotencyKey } from '@/lib/http/idempotency'
import { handleError, problem } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

// Pedido manual = SOLO monto total (sin selección de platos). Nombre y teléfono
// son opcionales; un único campo de dirección/referencia (máx 500).
const Schema = z.object({
  deliveryMethod: DeliveryMethodSchema,
  paymentIntent: PaymentIntentSchema,
  // AQUÍ vive la obligatoriedad de la banda, no en el esquema de la DB.
  //
  // El RPC conserva `p_delivery_distance_band DEFAULT NULL` para que la firma
  // aguante llamadas viejas sin reventar; una llamada sin banda queda marcada
  // como `delivery_fee_source = 'system'`. Pero por ESTE endpoint no puede
  // entrar un pedido sin banda: sin `.optional()`, zod lo rechaza con 422.
  //
  // Es deliberado y sigue el precedente del modal del motorizado en el v1
  // (`confirm-pickup-modal.tsx`), que tampoco tenía valor por defecto: obligar
  // a elegir en vez de caer a `near` en silencio. Un default aquí devolvería el
  // problema que esta migración vino a resolver, pero con dos botones en
  // pantalla dando falsa sensación de control.
  deliveryDistanceBand: z.enum(['near', 'far']),
  // OBLIGATORIO. Es cómo el motorizado identifica el pedido —lo más grande de
  // su tarjeta, lo que busca en la lista, lo que dice al llamar—, y era
  // opcional (`create_business_manual_order`, 0032) en el único canal que crea
  // pedidos en el piloto. Se exige en el borde, no en la columna: hay filas
  // viejas con NULL y un `not null` en la tabla necesitaría rellenarlas.
  customerName: z.string().trim().min(1).max(120),
  customerPhone: z
    .string()
    .trim()
    .max(20)
    .refine(
      (val) => !val || !(BLACKLISTED_PHONES as readonly string[]).includes(val.replace(/\D/g, '')),
      {
        message: 'Número de teléfono de prueba no permitido',
      },
    )
    .optional(),
  deliveryReference: z.string().trim().max(500).optional(),
  // `notes` se retiró en la migración 0127 junto con `p_notes`: era un campo que
  // el RPC aceptaba desde la 0080 y descartaba en silencio. Ningún cliente lo
  // enviaba. Una nota dirigida al MOTORIZADO es una idea aparte, sin diseñar.
  prepTimeMinutes: z.number().int().min(1).max(120).default(20),
  // 0129 · Es el TOTAL que la cajera le cobra al cliente, envío INCLUIDO. La
  // comida la deduce el RPC restando el envío de la banda.
  //
  // El campo se llamaba `orderAmount` y significaba solo comida, mientras la
  // pantalla lo rotulaba "Total del pedido": la cajera escribía 27 (25 + 2 de
  // envío) y el pedido salía a 29. El RENOMBRE ES PARTE DEL ARREGLO — un
  // frontend viejo que mande `orderAmount` se lleva un 422 aquí en vez de colar
  // un total por comida. Por eso NO hay alias de compatibilidad: mantener los
  // dos nombres vivos sería mantener viva la ambigüedad.
  //
  // Que el total cubra el envío NO se valida aquí: el envío depende de la banda
  // y de una cadena de fallback que solo el RPC resuelve. Allá se rechaza con un
  // mensaje que dice los dos números.
  totalAmount: z.number().positive().max(99_999_999.99),
  clientPaysWith: z.number().nonnegative().max(99_999_999.99).optional(),
  yapeAmount: z.number().nonnegative().max(99_999_999.99).optional(),
  cashAmount: z.number().nonnegative().max(99_999_999.99).optional(),
  // 0145 · La fila del directorio que la cajera eligió en el popup. Opcional: es
  // NULL para el cliente nuevo, para "escribir dirección nueva", y cuando la
  // cajera editó el texto y se desvinculó.
  //
  // NO se confía en él como permiso de nada: el RPC comprueba que la fila exista
  // Y que sea del MISMO teléfono antes de copiarle las coordenadas. Un id de
  // otro cliente se ignora en vez de mandar al motorizado al GPS de otra casa.
  addressDirectoryId: z.string().uuid().optional(),
  // CAX-A-006 · El aviso de «ya hay un pedido reciente» (409 con `previousShortId`) que recibió ESTE formulario: la
  // `Idempotency-Key` de aquel envío y su `previousShortId`. Sin él no se crea. `null` = no vio ninguno. Si falta, es el
  // panel anterior, que no sabe confirmar: la base lo reconoce por su sesión.
  previousNotice: z
    .object({ key: z.string().uuid(), shortId: z.string().min(1).max(20) })
    .nullable()
    .optional(),
})

/**
 * El aviso de CAX-B-006, para leer con prisa: qué pedidos mirar y qué tocar. Los nombra todos aquí porque el panel anterior
 * solo enseña este texto. Historial, porque un pedido terminado en otra jornada ya no sale en Pedidos. Sin datos del
 * cliente: aquel panel busca palabras en él y lo cambiaría por otro mensaje.
 */
function noticeText(previous: { shortId: string; total: string }[]): string {
  const orders = previous
    .map((o) => `#${o.shortId} (S/ ${o.total.replace(/\.00$/, '')})`)
    .join(', ')
  return `¿Ya lo registraste? Mira en Pedidos o Historial: ${orders}. Si es otro, toca de nuevo.`
}

/** El `session_id` de un token que `requireRole` ya validó: el mismo hasta que se vuelva a entrar en ese navegador. */
function sessionIdOf(token: string): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'))
    return typeof claims.session_id === 'string' ? claims.session_id : undefined
  } catch {
    return undefined
  }
}

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/**
 * El negocio crea un pedido manual (por teléfono). 403 si está bloqueado.
 *
 * Exige `Idempotency-Key` (0311): el pedido y su clave se guardan en una transacción, así que
 * reintentar tras un corte devuelve el mismo pedido en vez de crear otro. Un pedido que creó la API
 * anterior no tiene clave: si es del mismo cliente y reciente, se avisa (409) y no se crea hasta que ese mismo envío lo
 * confirme con `previousNotice` (CAX-A-006).
 */
export async function POST(req: Request): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { user, token } = await requireRole(req, 'business')
    const key = req.headers.get('idempotency-key')
    if (!key || !isIdempotencyKey(key)) {
      return problem('validation_error', {
        detail: 'No se pudo identificar este envío. Recarga la página e intenta de nuevo.',
        requestId,
        headers: corsHeaders(req),
      })
    }
    // La confirmación no es parte del pedido: fuera de la huella, el envío que confirma sigue siendo el que avisó.
    const { previousNotice, ...body } = Schema.parse(await req.json())
    const { data, error } = await createManualOrderIdempotently(createServiceClient(), {
      businessUserId: user.id,
      key,
      requestHash: await sha256Hex(JSON.stringify(body)),
      args: {
        p_delivery_method: body.deliveryMethod,
        p_payment_intent: body.paymentIntent,
        p_customer_name: body.customerName ?? undefined,
        p_customer_phone: body.customerPhone ?? undefined,
        p_total_amount: body.totalAmount,
        p_prep_time_minutes: body.prepTimeMinutes,
        p_delivery_reference: body.deliveryReference ?? undefined,
        p_delivery_distance_band: body.deliveryDistanceBand,
        p_client_pays_with: body.clientPaysWith ?? undefined,
        p_yape_amount: body.yapeAmount ?? undefined,
        p_cash_amount: body.cashAmount ?? undefined,
        p_address_directory_id: body.addressDirectoryId ?? undefined,
        p_session_id: sessionIdOf(token),
        p_previous_notice: previousNotice,
      },
    })
    if (error) {
      if (error.code === 'IK409') {
        // CAX-B-004: `conflict`, no `idempotency_conflict`, y sin esa palabra en el texto. Una pestaña del panel
        // anterior, al leer cualquiera de las dos, genera otra clave y reenvía sola: un pedido que nadie pidió.
        // Todos los 409 de esta ruta son `conflict`. El aviso lo lee la cajera tal cual en ese panel.
        throw new DomainError(
          'Tu envío anterior ya quedó registrado. Revísalo en Pedidos antes de seguir. Solo si este es otro pedido, vuelve a tocar el botón.',
          'conflict',
        )
      }
      if (error.code === 'P0002') throw new DomainError(error.message, 'not_found')
      if (error.code === 'P0001') throw new DomainError(error.message, 'forbidden')
      throw new Error(error.message)
    }
    if (data?.previous?.[0]) {
      // CAX-B-006: tampoco lleva la palabra «idempotency», por lo mismo de arriba. `previousShortId` lo distingue del
      // otro 409: este envío no creó ningún pedido.
      return problem('conflict', {
        detail: noticeText(data.previous),
        previousShortId: data.previous[0].shortId,
        requestId,
        headers: corsHeaders(req),
      })
    }
    // `replayed` va también en el cuerpo: CORS no expone la cabecera y el panel la necesita.
    const replayed = data?.replayed === true
    return Response.json(
      { data: { ...(data?.data as Record<string, unknown>), replayed } },
      {
        status: 201,
        headers: { ...corsHeaders(req), 'idempotency-replayed': String(replayed) },
      },
    )
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
