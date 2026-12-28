import {
  cents,
  changedTotal,
  findOwnOrderId,
  isMoneyNumber,
  orderRejectionReason,
  paymentBlockShortId,
  quoteDelivery,
} from '@tindivo/backend/ordering'
import { createLogger } from '@tindivo/backend/shared'
import { CreateOrderRequestSchema, getOpenStatus, parseClientContext } from '@tindivo/contracts'
import { DomainError, PaymentBlockedError } from '@tindivo/core'
import { listCustomerOrders } from '@/lib/customer/history'
import { requireRole } from '@/lib/http/auth'
import { corsHeaders, handleOptions } from '@/lib/http/cors'
import { sha256Hex } from '@/lib/http/hash'
import { createIdempotently, findStoredCreation, isIdempotencyKey } from '@/lib/http/idempotency'
import { privateHeaders } from '@/lib/http/private-response'
import { handleError, ok, problem } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { sendOrderCreated, sendOrderValidation } from '@/lib/inngest/client'
import { hasConfirmedOpening } from '@/lib/opening/service-day'
import { createServiceClient } from '@/lib/supabase/service'
import { createUserClient } from '@/lib/supabase/user'

const log = createLogger({ module: 'customer-orders' })

export const dynamic = 'force-dynamic'

/**
 * Códigos de negocio estables de `create_customer_order` (DB-16) -> texto para el
 * cliente. Los P0001 antiguos siguen viajando con su mensaje en español.
 */
const ORDER_RPC_ERRORS: Record<string, string> = {
  pickup_requires_prepaid: 'Un recojo se paga por adelantado. Elige el prepago para continuar.',
}

/** Modo ocupado: el negocio pausó (futuro o 'infinity'). */
function isBusinessPaused(until: string | null): boolean {
  if (!until) return false
  if (until === 'infinity') return true
  const t = Date.parse(until)
  return Number.isFinite(t) && t > Date.now()
}

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/** Historial de pedidos de comida del cliente de la sesión, paginado por cursor. */
export async function GET(req: Request): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { token, user } = await requireRole(req, 'customer')
    return ok(await listCustomerOrders(token, user.id, req), { headers: privateHeaders(req) })
  } catch (err) {
    return handleError(err, requestId, req)
  }
}

/** Crea un pedido del cliente. Requiere sesión de cliente + Idempotency-Key. */
export async function POST(req: Request): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const idempotencyKey = req.headers.get('idempotency-key')
    if (!idempotencyKey) {
      return problem('validation_error', {
        detail: 'Falta el header Idempotency-Key',
        requestId,
        headers: corsHeaders(req),
      })
    }

    if (!isIdempotencyKey(idempotencyKey)) {
      return problem('validation_error', {
        detail: 'Idempotency-Key debe ser un UUID',
        requestId,
        headers: corsHeaders(req),
      })
    }

    const { token, user } = await requireRole(req, 'customer')
    const { expectedTotal, ...body } = CreateOrderRequestSchema.parse(await req.json())
    // El hash va sobre el cuerpo tal como llegó, igual que antes de normalizar: así un
    // reintento de un pedido ya guardado sigue encontrando su respuesta original.
    // `expectedTotal` se queda fuera: es una condición del envío, no parte del pedido. Quien
    // perdió la respuesta y cotizó otra vez recibe el pedido que ya existe, no un conflicto.
    const requestHash = await sha256Hex(JSON.stringify(body))
    // Postgres compara UUID sin distinguir mayúsculas; consultas, subtotal y RPC usan la misma identidad.
    body.items = body.items.map((item) => ({
      ...item,
      menuItemId: item.menuItemId.toLowerCase(),
      modifiers: item.modifiers?.map((id) => id.toLowerCase()),
    }))
    const service = createServiceClient()

    // Replay temprano, ANTES de TODOS los guards que dependen del estado actual
    // (teléfono, contraentrega, tope, pausa, capacidades, horario, apertura): el
    // estado pudo cambiar entre el intento original y el reintento (el negocio
    // cerró a las 23:00, el cliente ya tiene historial…) y un reintento de un
    // pedido YA creado debe ver su 201 original (H-4). Aislado por usuario: la
    // clave de A no devuelve nada a B.
    const stored = await findStoredCreation(service, {
      userId: user.id,
      scope: 'create_order',
      key: idempotencyKey,
      requestHash,
    })
    if (stored && 'conflict' in stored) {
      throw new DomainError(
        'Idempotency-Key reutilizada con un payload distinto',
        'idempotency_conflict',
      )
    }
    if (stored && 'inFlight' in stored) {
      throw new DomainError('Solicitud idéntica en proceso; reintenta en un momento', 'conflict')
    }
    if (stored) {
      return Response.json(stored.body, {
        status: 201,
        headers: { ...privateHeaders(req), 'idempotency-replayed': 'true' },
      })
    }

    // Defensa en profundidad: verificar teléfono verificado
    const { data: profile } = await service
      .from('customer_profiles')
      .select('phone_verified_at, phone')
      .eq('user_id', user.id)
      .maybeSingle()

    const customerPhone = profile?.phone?.replace(/^[+]51/, '')
    if (!profile?.phone_verified_at || !customerPhone || !/^9[0-9]{8}$/.test(customerPhone)) {
      return problem('forbidden', {
        detail: 'Verifica tu número de WhatsApp antes de hacer un pedido.',
        requestId,
        headers: corsHeaders(req),
      })
    }

    // Guardia de contraentrega: verificar elegibilidad si el pago es contraentrega
    if (body.paymentIntent === 'pending_cash' || body.paymentIntent === 'pending_yape') {
      // 1. Verificar historial — DELEGADO, no reimplementado.
      //
      // Aquí vivía una TERCERA copia de la regla: `count` de pedidos
      // `delivered` de esta cuenta. Cuando la 0171 amplió qué cuenta como
      // historial —las entregas del teléfono verificado, incluidas las de los
      // pedidos que tomó la cajera, y las del v1 en el directorio—, esta copia
      // se quedó con el criterio viejo y rechazaba con 403 pedidos que la RPC
      // sí aceptaba. El vecino conocido veía la contraentrega en pantalla y se
      // estrellaba al confirmar.
      //
      // "Defensa en profundidad" no puede significar reimplementar la regla:
      // significa volver a preguntarla. Ahora las dos capas llaman al mismo
      // predicado, así que no pueden divergir otra vez.
      // Y SE PREGUNTA EL MISMO PREDICADO QUE APLICA LA RPC, NO UNO MÁS DURO.
      //
      // Aquí se llamaba a `customer_trusted_for_contraentrega`, que responde
      // `decision = 'trusted'` a secas. La RPC, desde la 0211, acepta ADEMÁS al
      // cliente sin historial cuyo GPS cae dentro de San Jacinto: lo deja pasar
      // a `validando` con la llamada de la cajera. O sea que esta capa cortaba
      // con 403 el único caso que la 0211 existe para abrir, y esa migración
      // entera —con sus tests verdes contra la RPC— estaba muerta a través del
      // HTTP. Es el MISMO fallo que ya se corrigió aquí una vez (la copia del
      // historial a mano), reaparecido por elegir el predicado equivocado en
      // vez de por reimplementarlo.
      //
      // `customer_contraentrega_decision` es la fuente única. Solo se rechaza
      // lo que la RPC también rechazaría; en todo lo demás la última palabra la
      // tiene ella, dentro de su propia transacción.
      const { data: decision, error: decisionError } = await service.rpc(
        'customer_contraentrega_decision',
        { p_customer_user_id: user.id },
      )

      // Y SE CORTA SOLO LO QUE SE PUEDE DECIDIR AQUÍ SIN COPIAR NADA.
      //
      // `risk_blocked` es la única respuesta que no depende de más contexto: la
      // cuenta tiene strikes o bloqueo manual, y eso no lo levanta ni el GPS ni
      // el mostrador (DECISIONS §8 — la sanción es de la cuenta, no del canal).
      //
      // `no_history` SÍ depende de contexto que esta capa no tiene: del GPS en
      // vivo para un delivery, y de la presencia física para un recojo «ahora».
      // Resolverlo aquí obligaría a reescribir `customer_gps_in_coverage` y las
      // reglas de recojo en TypeScript, que es exactamente la tercera copia que
      // esta función ya pagó una vez. Lo decide la RPC, dentro de su propia
      // transacción, y su `raise` viaja como 422 con el mismo texto de siempre.
      if (decisionError !== null || decision === 'risk_blocked') {
        return problem('forbidden', {
          reason: 'prepay_required',
          detail: 'Tu primer pedido debe ser con pago adelantado.',
          requestId,
          headers: corsHeaders(req),
        })
      }

      // 2. Verificar tope usando el prepay_threshold de app_settings.
      //
      // El total es el MISMO que cotiza `checkout/quote` y que compara
      // `create_customer_order` (0283): subtotal + envío tras la promoción de
      // lanzamiento o la de plato, en la banda del punto (`quoteDelivery`). Antes se
      // sumaba siempre la tarifa cercana, y un total que la cotización dejaba bajo el
      // umbral se rechazaba aquí. Si falla CUALQUIER lectura del cálculo (umbral, precios,
      // banda, tarifas o promociones) no se corta: lo decide la RPC en su transacción.
      const { data: thresholdSetting, error: thresholdErr } = await service
        .from('app_settings')
        .select('value')
        .eq('key', 'prepay_threshold')
        .maybeSingle()
      const rawThreshold = thresholdSetting?.value
      // Solo un número JSON finito ordinario (que cabe en numeric(10,2) y sin fracción de céntimo)
      // habilita el 403; ausente o null: el respaldo 80
      // (como `create_customer_order`). CUALQUIER otro valor (cadena, aunque parezca un número
      // como "80" o "1e309"; booleano; objeto; NaN; Infinity) es una configuración que
      // JavaScript y PostgreSQL leen distinto: la guardia se abstiene y decide la RPC.
      const thresholdMalformed = rawThreshold != null && !isMoneyNumber(rawThreshold)
      const threshold = isMoneyNumber(rawThreshold) ? rawThreshold : 80

      const itemIds = body.items.map((i) => i.menuItemId)
      const modifierIds = body.items.flatMap((i) => i.modifiers || [])

      const { data: itemsData, error: itemsErr } = await service
        .from('menu_items')
        .select('id, base_price')
        .in('id', itemIds)

      const { data: modifiersData, error: modifiersErr } =
        modifierIds.length > 0
          ? await service
              .from('menu_modifier_options')
              .select('id, additional_price')
              .in('id', modifierIds)
          : { data: [], error: null }

      let subtotalCents = 0
      for (const item of body.items) {
        const itemDb = itemsData?.find((db) => db.id === item.menuItemId)
        if (itemDb) {
          let unitCents = cents(Number(itemDb.base_price))
          for (const modId of item.modifiers || []) {
            const modDb = modifiersData?.find((db) => db.id === modId)
            if (modDb) {
              unitCents += cents(Number(modDb.additional_price))
            }
          }
          subtotalCents += unitCents * item.quantity
        }
      }

      const delivery = await quoteDelivery(service, createUserClient(token), {
        businessId: body.businessId,
        isDelivery: body.deliveryMethod === 'delivery',
        coordinates: body.coordinates,
        itemIds,
        onBandError: 'unreliable',
        logScope: 'orders',
      })

      const calculatedTotalCents = subtotalCents + delivery.deliveryCents
      const readsReliable =
        delivery.reliable && !thresholdErr && !thresholdMalformed && !itemsErr && !modifiersErr
      if (readsReliable && calculatedTotalCents > cents(threshold)) {
        // El mensaje nombra el ENVÍO porque el umbral se compara contra el total
        // con delivery dentro, aquí y en `create_customer_order` (0194). Decir
        // solo «pedidos mayores a S/80» dejaba fuera esa mitad: una bolsa de
        // S/80 justos con S/2 de envío se rechaza, y el cliente mira su bolsa,
        // ve 80, y el sistema le parece roto.
        return problem('forbidden', {
          reason: 'prepay_required',
          detail: `El total con envío (S/ ${(calculatedTotalCents / 100).toFixed(2)}) pasa de S/ ${threshold}, así que el pago debe ser adelantado.`,
          requestId,
          headers: corsHeaders(req),
        })
      }
    }

    // Negocio inactivo, bloqueado o inexistente: no recibe pedidos.
    const { data: biz } = await service
      .from('businesses')
      .select('accepting_orders_until,accepts_web_delivery,accepts_web_pickup,is_active,is_blocked')
      .eq('id', body.businessId)
      .maybeSingle()

    if (!biz?.is_active || biz.is_blocked) {
      return problem('conflict', {
        reason: 'business_unavailable',
        detail: 'Este restaurante no está disponible para recibir pedidos.',
        requestId,
        headers: corsHeaders(req),
      })
    }

    if (isBusinessPaused(biz.accepting_orders_until ?? null)) {
      return problem('forbidden', {
        detail: 'El restaurante está pausado temporalmente. Vuelve a intentar en unos minutos.',
        requestId,
        headers: corsHeaders(req),
      })
    }

    // Capacidades: un negocio en modo catálogo (WhatsApp) no recibe pedidos web.
    // Defensa en profundidad — el RPC create_customer_order no valida esto.
    if (body.deliveryMethod === 'delivery' && !biz?.accepts_web_delivery) {
      return problem('conflict', {
        detail: 'Este negocio no acepta pedidos con delivery. Pide por WhatsApp desde su página.',
        requestId,
        headers: corsHeaders(req),
      })
    }
    if (body.deliveryMethod === 'pickup' && !biz?.accepts_web_pickup) {
      return problem('conflict', {
        detail: 'Este negocio no acepta recojo en local.',
        requestId,
        headers: corsHeaders(req),
      })
    }

    // Horario de atención: fuera de horario no se aceptan pedidos web.
    // Sin horario configurado = siempre abierto. Mensaje distinto al de pausa
    // (403 "pausado temporalmente" arriba): cerrado es 409 y menciona la apertura.
    const { data: scheduleRows } = await service
      .from('business_schedule')
      .select('day_of_week,is_open,shift1_start,shift1_end,shift2_start,shift2_end')
      .eq('business_id', body.businessId)
    const openStatus = getOpenStatus(scheduleRows ?? [], new Date())
    if (openStatus.kind === 'closed') {
      return problem('conflict', {
        detail:
          openStatus.opensToday && openStatus.opensAt
            ? `El restaurante está cerrado ahora. Abre hoy a las ${openStatus.opensAt}.`
            : 'El restaurante está cerrado ahora. Revisa su horario de atención.',
        requestId,
        headers: corsHeaders(req),
      })
    }

    // Apertura del día: estar dentro del horario no basta, alguien del negocio
    // tiene que haber confirmado que hoy atienden. Es lo que evita que entren
    // pedidos a un local que ese día no abrió.
    //
    // `null` = no se pudo consultar. En ese caso se deja pasar a propósito: un
    // fallo transitorio de la base no puede dejar al negocio sin vender, y el
    // pedido sin aceptar expira solo a los 15 minutos.
    const openingConfirmed = await hasConfirmedOpening(service, body.businessId)
    if (openingConfirmed === false) {
      return problem('conflict', {
        detail: 'El restaurante todavía no ha confirmado que atiende hoy. Inténtalo más tarde.',
        requestId,
        headers: corsHeaders(req),
      })
    }

    // El pedido y su clave de idempotencia se guardan en UNA transacción (0251):
    // si el proceso cae después del commit, el reintento recupera el pedido en
    // vez de duplicarlo o quedarse en un 409 «en proceso».
    const clientPlatform = parseClientContext(req.headers)?.platform ?? null
    const result = await (async () => {
      const { data, error } = await createIdempotently(service, {
        userId: user.id,
        scope: 'create_order',
        key: idempotencyKey,
        requestHash,
        args: {
          p_customer_user_id: user.id,
          p_business_id: body.businessId,
          p_delivery_method: body.deliveryMethod,
          p_payment_intent: body.paymentIntent,
          p_customer_name: body.customerName,
          p_customer_phone: customerPhone,
          /*
            EN UN RECOJO ESTOS DOS LLEGAN VACÍOS, y hay que saberlo aguas abajo.

            Se queda el `?? ''` y NO se cambia a `null`: los tipos generados de
            la RPC declaran los dos como `string` —la función los tiene sin
            DEFAULT— así que mandar `null` obliga a un cast que el siguiente
            `pnpm db:types` volvería a romper. La normalización vive en
            `OrderVM` (`view-model.ts`), que es donde el panel ya la hacía para
            la dirección y le faltaba para la referencia.
          */
          p_delivery_address: body.deliveryAddress ?? '',
          p_delivery_reference: body.deliveryReference ?? '',
          p_delivery_lat: body.coordinates?.lat ?? undefined,
          p_delivery_lng: body.coordinates?.lng ?? undefined,
          p_items: body.items.map((i) => ({
            menu_item_id: i.menuItemId,
            quantity: i.quantity,
            note: i.note ?? null,
            modifiers: i.modifiers ?? [],
          })),
          p_source: 'customer_pwa',
          // Only meaningful for cash on delivery (the RPC also guards by intent).
          p_client_pays_with:
            body.paymentIntent === 'pending_cash' ? (body.cashPayingWith ?? undefined) : undefined,
          p_customer_gps_lat: body.gpsValidation?.lat,
          p_customer_gps_lng: body.gpsValidation?.lng,
          p_customer_gps_accuracy_m: body.gpsValidation?.accuracyM,
          p_customer_gps_distance_to_center_km: body.gpsValidation?.distanceToCenterKm,
          p_customer_gps_method: body.gpsValidation?.method,
          // La nota al motorizado. El saneo de verdad —recorte, colapso de
          // saltos de línea y tope de 200— lo hace la RPC (0199): aquí solo se
          // pasa lo que el contrato ya validó.
          p_customer_notes: body.customerNotes || undefined,
          // La calidad del punto de ENTREGA, que el motorizado necesita para
          // saber si fiarse del pin o leer la referencia (0207). No se recalcula
          // aquí: es una foto de lo que la dirección del cliente sabía de sí
          // misma en el momento de pedir.
          p_delivery_accuracy_m: body.deliveryPointAccuracyM,
          p_delivery_confirmed_at: body.deliveryPointConfirmedAt,
          // CUÁNDO pasa por su recojo (0220). El contrato ya garantiza que
          // viene en pickup y que no viene en delivery, así que aquí se pasa
          // tal cual: la RPC lo vuelve a normalizar por su cuenta, y su default
          // es el lado caro ('later'), no el permisivo.
          p_pickup_timing: body.pickupTiming,
          // DESDE DÓNDE se pidió (D-33, 0281): lo lee el envoltorio y lo guarda en
          // `orders.client_platform`. Sin cabecera (la PWA de hoy) no se manda y queda NULL.
          ...(clientPlatform ? { client_platform: clientPlatform } : {}),
          // El total que el cliente confirmó (0316): lo compara el envoltorio con el que guardó.
          ...(expectedTotal ? { expected_total: expectedTotal } : {}),
        },
      })
      if (error) {
        if (error.code === 'IK409') {
          throw new DomainError(
            'Idempotency-Key reutilizada con un payload distinto',
            'idempotency_conflict',
          )
        }
        // El guard de pedido activo no puede dejar su propio rastro: el RAISE
        // revierte la transacción. Viaja en `details` y se registra aquí, contra
        // el pedido que bloqueó. Sirve para decidir con datos si hace falta un
        // "agregar a mi pedido": si salta tres veces al mes se deja así; si
        // salta veinte, se construye.
        const blocked = /^active_order_block:([^:]+):([^:]+):(.+)$/.exec(error.details ?? '')
        if (blocked?.[1] && blocked[2] && blocked[3]) {
          const [, blockingOrderId, blockingShortId, blockingStatus] = blocked
          await service
            .from('order_event_log')
            .insert({
              order_id: blockingOrderId,
              event_type: 'order.active_order_block',
              actor_role: 'cliente',
              actor_user_id: user.id,
              data: {
                blockingShortId,
                blockingStatus,
                businessId: body.businessId,
                attemptedPaymentIntent: body.paymentIntent,
              },
            })
            .then(undefined, () => {
              /* el registro es best-effort: nunca debe tapar el error real */
            })
        }
        if (error.code === 'P0002') throw new DomainError(error.message, 'not_found')
        const currentTotal = error.code === 'P0001' ? changedTotal(error) : undefined
        if (currentTotal) {
          throw new DomainError(
            `El total de tu pedido cambió: ahora es S/ ${currentTotal}. Revísalo y vuelve a confirmar.`,
            'conflict',
            'total_changed',
          )
        }
        // PB-1 (0304): un pago rechazado sin resolver bloquea pedir otro. 409 con el pedido que hay que resolver.
        const blockingShortId = error.code === 'P0001' ? paymentBlockShortId(error) : undefined
        if (blockingShortId) {
          throw new PaymentBlockedError(
            blockingShortId,
            await findOwnOrderId(service, blockingShortId, user.id),
          )
        }
        if (error.code === 'P0001') {
          throw new DomainError(
            ORDER_RPC_ERRORS[error.message] ?? error.message,
            'validation_error',
            orderRejectionReason(error.message),
          )
        }
        throw new Error(error.message)
      }
      return {
        status: 201,
        body: { data: data?.data },
        replayed: data?.replayed === true,
      }
    })()

    // Agenda el timeout de aceptación SOLO en creación real (no en replay).
    // Best-effort: un fallo de Inngest nunca debe romper la creación del pedido.
    if (!result.replayed) {
      const created = (result.body as { data?: { id?: string; status?: string; shortId?: string } })
        .data
      if (created?.id) {
        try {
          // Agenda el timer según el estado: validación para contraentrega con strike (5m) · aceptación (5m).
          // El pago prepago se realiza en tracking tras la aceptación del negocio.
          if (created.status === 'validando') await sendOrderValidation({ orderId: created.id })
          else await sendOrderCreated({ orderId: created.id })
          // El aviso al negocio NO se manda desde aquí. Salía por Inngest
          // (`order/notify-business`), o sea por un segundo camino de push con
          // su propia pareja VAPID y este mismo `catch` tragándose los
          // fallos: si no llegaba, no quedaba rastro en ningún sitio. Desde la
          // 0136 lo emite send-push al recibir `OrderCreated` del outbox, que es
          // transaccional con el pedido y deja fila en `push_delivery_log`.
        } catch (err) {
          // Solo quedan los temporizadores. El pedido ya está creado y el
          // negocio lo ve igual.
          log.warn('timer_schedule_failed', { requestId, error: err })
        }
      }
    }

    return Response.json(result.body, {
      status: result.status,
      headers: { ...privateHeaders(req), 'idempotency-replayed': String(result.replayed) },
    })
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
