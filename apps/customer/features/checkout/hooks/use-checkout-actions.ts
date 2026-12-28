'use client'

import { type ApiClient, type ApiEnvelope, ApiError, ApiHttpError } from '@tindivo/api-client'
import { type PaymentIntent, TERMINAL_STATUSES } from '@tindivo/contracts'
import { useEffect, useRef } from 'react'
import { saveAddress } from '@/components/auth-onboarding/persistence'
import type { BusinessDetail } from '@/features/catalog/types'
import type { CheckoutState } from '@/features/checkout/hooks/use-checkout-state'
import { cashError, payingAmount } from '@/features/checkout/lib/cash'
import { soles } from '@/features/checkout/lib/format'
import { gpsFailureOutcome } from '@/features/checkout/lib/gps-failure'
import {
  type CheckoutQuote,
  deliveryCoordinates,
  type QuoteRequest,
  quoteRequest,
} from '@/features/checkout/lib/quote'
import type { GeoBlockKind, GpsValidationPayload, OrderResult } from '@/features/checkout/types'
import { deliveryPointQuality } from '@/lib/address-record'
import {
  api,
  apiFor,
  isOtherAccountIn,
  NOT_SENT,
  SENT_BY_OTHER,
  SessionChangedError,
  UNKNOWN_BY_OTHER,
} from '@/lib/api'
import { bagFingerprint, clearSentCart, useCart } from '@/lib/cart'
import { isCartUnchanged, refreshCartValidation } from '@/lib/cart-refresh'
import { getLocationValidation, haversineKm } from '@/lib/coverage'
import {
  type Answer,
  type Found,
  type Next,
  type OrderServer,
  type PlacedOrder,
  readAttempt,
  releaseAttempt,
  resumeOrder,
  sendOrder,
} from '@/lib/order-attempt'
import { runExclusive } from '@/lib/run-exclusive'
import { createAudioTrigger } from '@/lib/sound'

/** No hubo respuesta. El siguiente toque va con la misma clave, así que no duplica. Texto de la app de negocios. */
const UNKNOWN =
  'No sabemos si el pedido entró. Vuelve a tocar el botón: si ya entró, no se duplica.'

/** El pedido de antes existe y no se sabe cuál es. Va con «Ver mis pedidos». */
export const ALREADY_SENT = 'Tu pedido sí se envió.'

/** Lo mismo, y además no se sabe si es lo que hay en la bolsa. Otro sale solo si la persona lo dice. Texto de Android. */
export const ANOTHER_ORDER = 'Tu pedido anterior sí llegó al restaurante. ¿Quieres hacer otro?'

/** Con estos avisos, confirmar otra vez no sirve: lo que toca es ver sus pedidos. */
export const leadsToOrders = (error: string | null): boolean =>
  error === ALREADY_SENT ||
  error === ANOTHER_ORDER ||
  // El rechazo del servidor, que no trae un código propio.
  /^ya tienes un pedido activo/i.test(error ?? '')

/** La clave ya creó un pedido con otro cuerpo. */
function isKeyConflict(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.code === 'idempotency_conflict' ||
      (err.status === 409 && err.message.toLowerCase().includes('idempotency')))
  )
}

/** Rechazos que puede causar un precio que cambió después de cotizar. No se creó nada. */
const PRICE_REASONS = ['total_changed', 'prepay_required', 'cash_amount_invalid']

/** No hay un total que confirmar. */
const quoteProblem = (err: unknown): string =>
  err instanceof ApiError && err.status < 500
    ? (err.problem.detail ?? err.message)
    : 'No pudimos calcular tu pedido. Inténtalo de nuevo.'

const sameAmount = (a: number, b: number) => Math.round(a * 100) === Math.round(b * 100)

interface PlaceOrderOptions {
  paymentIntent?: PaymentIntent
  skipGps?: boolean
  verifiedPhone?: string
}

export interface CheckoutActions {
  collectGpsValidation: (
    selectedPayment: PaymentIntent,
    skipGps: boolean,
  ) => Promise<{ payload?: GpsValidationPayload; issue?: GeoBlockKind }>
  placeOrder: (options?: {
    paymentIntent?: PaymentIntent
    skipGps?: boolean
    verifiedPhone?: string
  }) => Promise<void>
  /** «Ver mis pedidos», cuando `leadsToOrders`. */
  seeOrders: () => void
  /** «Ya revisé, hacer este pedido», con `ANOTHER_ORDER`: el siguiente envío es otro pedido. */
  allowAnother: () => void
}

/**
 * Qué pasa justo después de crear el pedido.
 *
 * Antes había una pantalla intermedia (`ConfirmedView`) con el código y un botón
 * «Ver seguimiento». Se quitó porque cobraba un clic por nada: el tracking ya
 * enseña el `#código` en su cabecera y además trae lo único que el cliente puede
 * necesitar en ese momento — **el botón de cancelar**, mientras el restaurante no
 * acepte. Quien enviaba un pedido «para probar» y volvía al inicio desde esa
 * pantalla no llegaba a saber que podía deshacerlo.
 *
 * En prepago también es el destino correcto: subir el comprobante de Yape vive
 * en el tracking (`tracking-prepay.tsx`), no en el checkout.
 *
 * `replace` y no `push`: el checkout se queda sin carrito en cuanto el pedido
 * existe (`cart.clear()`), así que dejarlo en el historial solo sirve para que
 * «atrás» lleve a una pantalla vacía que rebota sola.
 *
 * `setConfirmed` se mantiene aunque ya no pinte nada: es el guard que impide que
 * los efectos de «carrito vacío» y «negocio en modo catálogo» redirijan durante
 * el instante que va desde que se limpia el carrito hasta que la navegación
 * ocurre.
 */
export function useCheckoutActions(state: CheckoutState): CheckoutActions {
  const {
    cart,
    deliveryMethod,
    pickupTiming,
    payment,
    cashChoice,
    cashCustom,
    total,
    selectedAddress,
    manualAddr,
    userId,
    phone,
    verifiedPhone,
    name,
    setError,
    setLoading,
    setLocating,
    setGeoBlock,
    setConfirmed,
    router,
    setBlocked,
    setShowOtpSheet,
    maxCashBill,
    maxChange,
    refreshMaxChange,
    customerNote,
    hasDeliveryHistory,
    takePrefetchedGpsFix,
    acceptQuote,
  } = state

  const account = userId ?? ''

  async function collectGpsValidation(
    selectedPayment: PaymentIntent,
    skipGps: boolean,
  ): Promise<{ payload?: GpsValidationPayload; issue?: GeoBlockKind }> {
    // EL RECOJO YA NO SE SALTA ESTO, Y LOS DOS TIPOS DE RECOJO NO SON IGUALES.
    //
    // Antes había un `deliveryMethod !== 'delivery'` aquí que devolvía `{}` sin
    // pedir nada. El efecto no era «pickup sin antifraude»: era el contrario.
    // `create_customer_order` evalúa `customer_contraentrega_decision` ANTES de
    // ramificar por método, así que un recojo en efectivo llegaba sin
    // coordenadas, `customer_gps_in_coverage` daba false, y el vecino sin
    // historial que quería recoger su comida se estrellaba contra «Pago
    // adelantado requerido». El canal estaba cerrado, no abierto.
    //
    //   · 'later' -> se comporta EXACTAMENTE como un delivery. La comida se
    //     hace sin nadie delante, y el GPS es lo único que distingue al vecino
    //     de alguien que encargó un plantón desde otra provincia.
    //
    //   · 'now'   -> se captura, pero NUNCA bloquea. La garantía de ese pedido
    //     es la cajera mirando al cliente, no la coordenada; y el mostrador es
    //     bajo techo, que es justo donde el GPS falla. Un `issue` aquí abriría
    //     `GeoBlockSheet` («paga por adelantado») a alguien que está de pie
    //     delante de la caja con el billete en la mano. La lectura se manda
    //     igual porque como EVIDENCIA vale —queda en el pedido—; lo que no hace
    //     es decidir.
    const recojoPresencial = deliveryMethod === 'pickup' && pickupTiming === 'now'
    if (skipGps) return { payload: { method: 'manual_skip_prepaid' } }

    try {
      const cfg = await getLocationValidation()
      // La lectura ya está en curso desde que se montó el checkout
      // (`use-checkout-state.ts`), así que lo normal es que esto resuelva de
      // una: sigue siendo GPS en vivo de esta sesión, solo que pedido antes.
      const fix = await takePrefetchedGpsFix(cfg.timeoutMs)
      const distance = haversineKm(
        { lat: fix.lat, lng: fix.lng },
        { lat: cfg.centerLat, lng: cfg.centerLng },
      )
      const accuracyM = fix.accuracyM
      const method = accuracyM > cfg.maxAccuracyM ? 'gps_low_accuracy' : 'gps_high_accuracy'

      // 0211: estos dos cortes protegen una relación de confianza YA GANADA —
      // una cuenta con `compra_previa` que de golpe reporta estar lejos, o con
      // señal mala, es sospechosa y merece el sheet de reintentar/prepagar.
      // Un cliente SIN historial no tiene esa confianza que proteger, y
      // `customer_gps_in_coverage` (servidor) SÍ acepta `gps_low_accuracy` para
      // su crédito de GPS (DECISIONS.md §8) — cortar aquí antes de mandarlo
      // dejaba ese camino inalcanzable desde la app real, aunque el backend y
      // los tests lo dieran por bueno. Para él, que decida el servidor.
      if (
        accuracyM > cfg.maxAccuracyM &&
        selectedPayment !== 'prepaid' &&
        hasDeliveryHistory &&
        !recojoPresencial
      ) {
        return { issue: 'low_accuracy' }
      }
      if (
        distance > cfg.warningRadiusKm &&
        selectedPayment !== 'prepaid' &&
        hasDeliveryHistory &&
        !recojoPresencial
      ) {
        return { issue: 'far' }
      }

      return {
        payload: {
          lat: fix.lat,
          lng: fix.lng,
          accuracyM,
          distanceToCenterKm: Math.round(distance * 1000) / 1000,
          method,
        },
      }
    } catch {
      return gpsFailureOutcome({ selectedPayment, recojoPresencial, hasDeliveryHistory })
    }
  }

  // Quien sale con «Volver» antes de que el pedido se envíe, lo deja sin enviar: puede regresar, marcar otro pago y ver
  // Yape mientras el intento anterior sale en efectivo.
  const enPantalla = useRef(false)
  useEffect(() => {
    enPantalla.current = true
    return () => {
      enPantalla.current = false
    }
  }, [])

  // Un solo intento de pedido a la vez: un segundo toque no debe abrir otro flujo.
  const placingRef = useRef(false)

  async function placeOrder(options?: PlaceOrderOptions) {
    await runExclusive(placingRef, () => placeOrderOnce(options))
  }

  /** El pedido de antes que existe y no se abrió, mientras se enseña su aviso. */
  const existing = useRef<{ key: string; bag: string | null } | null>(null)

  /** Entró otra cuenta y este toque no envió nada. Con un envío anterior sin respuesta no se dice «No se envió». */
  function stopForOther() {
    setError(readAttempt(account) ? UNKNOWN_BY_OTHER : NOT_SENT)
    setLoading(false)
  }

  function stop(message: string) {
    if (isOtherAccountIn(userId)) {
      stopForOther()
      return
    }
    setError(message)
    setLoading(false)
  }

  /**
   * El pedido ya existe. Si ahora hay otra cuenta en el navegador no se abre, porque es de quien lo hizo; y la bolsa que
   * salió se vacía igual: llena, se podía volver a enviar con otra clave.
   */
  function openOrder(order: PlacedOrder, bag: string) {
    setConfirmed(order)
    clearSentCart(bag)
    if (isOtherAccountIn(userId)) {
      setError(SENT_BY_OTHER)
      setLoading(false)
      return
    }
    router.replace(`/pedido/${order.shortId}`)
  }

  /** Lo ve en su lista. Si consta de qué bolsa es, se vacía y queda resuelto; si no, confirmar vuelve a preguntar. */
  function seeOrders() {
    if (isOtherAccountIn(userId)) {
      stopForOther()
      return
    }
    setConfirmed({ shortId: null })
    const { key, bag } = existing.current ?? {}
    if (key && bag) {
      releaseAttempt(account, key)
      clearSentCart(bag)
    }
    router.replace('/pedidos')
  }

  function allowAnother() {
    if (existing.current) releaseAttempt(account, existing.current.key)
    existing.current = null
  }

  /** Enseña los montos nuevos y espera a que los confirme. Aquí no se envía nada. */
  function showNewTotal(request: QuoteRequest, fresh: CheckoutQuote) {
    acceptQuote(request, fresh)
    setError(`El total cambió a ${soles(Number(fresh.total))}. Revísalo y vuelve a confirmar.`)
  }

  /**
   * El precio cambió entre la cotización y el pedido: se vuelve a cotizar, y sale solo si la persona confirma otra vez.
   * `true`: ya se le dijo. Si no se pudo cotizar o el total es el mismo, vale el motivo del servidor; salvo con
   * `total_changed`, que nombra un total que el botón no enseña.
   */
  async function requote(
    error: ApiError,
    request: QuoteRequest,
    quote: () => Promise<CheckoutQuote>,
  ) {
    const reason = error.problem.reason ?? ''
    if (!PRICE_REASONS.includes(reason)) return false
    const tellNoTotal = (err?: unknown) => {
      if (reason !== 'total_changed') return false
      setError(quoteProblem(err))
      return true
    }
    try {
      const fresh = await quote()
      if (sameAmount(Number(fresh.total), total)) return tellNoTotal()
      showNewTotal(request, fresh)
      return true
    } catch (err) {
      if (err instanceof SessionChangedError) {
        stopForOther()
        return true
      }
      return tellNoTotal(err)
    }
  }

  /** El servidor no aceptó el pedido, o no salió. */
  async function tell(error: unknown) {
    if (!(error instanceof ApiError)) {
      stopForOther()
      return
    }
    if (/bloquead/i.test(error.problem.detail ?? '')) {
      setLoading(false)
      setBlocked(true)
      return
    }
    setError(error.problem.detail ?? error.message)
    if (error.status === 422 && error.code === 'validation_error') {
      await refreshCartValidation(
        (businessId) => api.get<ApiEnvelope<BusinessDetail>>(`/public/businesses/${businessId}`),
        useCart.getState,
        { businessId: cart.businessId, lines: cart.lines },
      )
    }
    setLoading(false)
  }

  /** Hace lo que decidió `order-attempt`. `true`: hay que mandar el pedido. */
  async function follow(next: Next): Promise<boolean> {
    if (next.do === 'open') openOrder(next.order, next.bag)
    if (next.do === 'orders') {
      existing.current = next
      stop(next.bag ? ALREADY_SENT : ANOTHER_ORDER)
    }
    if (next.do === 'wait') stop(UNKNOWN)
    if (next.do === 'tell') await tell(next.error)
    return next.do === 'send'
  }

  /** Las preguntas y el envío de `order-attempt`, con la API. */
  function orderServer(ownApi: ApiClient, body?: unknown): OrderServer {
    async function isClosed(order: PlacedOrder & { status?: string }): Promise<boolean | null> {
      try {
        const status =
          order.status ??
          (await ownApi.get<{ status: string }>(`/public/orders/${order.shortId}`)).status
        return TERMINAL_STATUSES.some((terminal) => terminal === status)
      } catch {
        return null
      }
    }
    async function ask(key: string): Promise<Found> {
      try {
        const { data } = await ownApi.get<{
          data: { state: string; order: (PlacedOrder & { status?: string }) | null }
        }>(`/customer/orders/attempts/${key}`)
        if (data.order) {
          return { is: 'order', order: data.order, closed: await isClosed(data.order) }
        }
        return { is: data.state === 'unknown' ? 'unreachable' : 'no-record' }
      } catch (err) {
        const missing =
          (err instanceof ApiError || err instanceof ApiHttpError) && err.status === 404
        return { is: missing ? 'no-record' : 'unreachable' }
      }
    }
    async function post(key: string): Promise<Answer> {
      try {
        const { data } = await ownApi.post<{ data: OrderResult }>('/customer/orders', body, key)
        // Sin su `status`: si es una repetición, es el de cuando se creó.
        return { is: 'created', order: { id: data.id, shortId: data.shortId } }
      } catch (error) {
        if (isKeyConflict(error)) return { is: 'conflict' }
        const refused = error instanceof ApiError && error.status < 500
        if (refused || error instanceof SessionChangedError) return { is: 'rejected', error }
        return { is: 'lost' }
      }
    }
    return { ask, isClosed, post }
  }

  async function placeOrderOnce(options?: PlaceOrderOptions) {
    // El pedido es de la cuenta que enseña esta pantalla: si al firmarlo la sesión ya es de otra, no sale (CAX-D-013).
    const ownApi = apiFor(userId)
    const triggerSubmittedSound = createAudioTrigger('orderSubmitted')
    const selectedPayment = options?.paymentIntent ?? payment
    const paying = payingAmount(cashChoice, cashCustom, { total, maxCashBill, maxChange })
    setError(null)
    existing.current = null

    // Validar cambio de teléfono.
    //
    // `options.verifiedPhone` lo pasa la hoja del OTP al terminar, y no es
    // redundante con el estado: quien llama desde `onVerified` tiene la
    // `placeOrder` del render en que se abrió la hoja, y en ella
    // `verifiedPhone` todavía es el de antes. Sin esto la hoja se reabría justo
    // después de verificar y mandaba otro SMS, que además gastaba uno de los
    // tres intentos del día.
    const cleanPhone = phone.replace(/\D/g, '')
    const phoneChanged = cleanPhone !== (options?.verifiedPhone ?? verifiedPhone)
    if (phoneChanged) {
      setShowOtpSheet(true)
      return
    }

    // Ocupado desde aquí, antes de cualquier espera: `loading` apaga las opciones de la pantalla. Sin eso, quien tocaba
    // Yape mientras se consultaba el vuelto o el GPS veía Yape marcado y el pedido salía en efectivo.
    setLoading(true)

    // Antes de calcular el total: un pedido anterior pudo gastar la promo, y se avisaría de un cambio que no hay.
    if (!(await follow(await resumeOrder(account, orderServer(ownApi))))) return

    // `deliveryMethod !== 'pickup'`: en recojo no se pregunta el billete ni se
    // manda, así que este techo —que es el del sencillo del motorizado— no
    // tiene nada contra qué comparar. Ver el `cashPayingWith` de más abajo.
    if (selectedPayment === 'pending_cash' && deliveryMethod !== 'pickup') {
      // El techo se vuelve a PREGUNTAR aquí, no se reutiliza el que trajo la
      // pantalla al montar: entre que el cliente eligió su billete y tocó
      // confirmar, la cajera pudo declarar otro sencillo. Y la regla es la
      // misma función que pinta el selector — ver `lib/cash.ts`.
      const freshMaxChange = await refreshMaxChange()
      const mal = cashError(paying, { total, maxCashBill, maxChange: freshMaxChange })
      if (mal) {
        setError(mal)
        setLoading(false)
        return
      }
    }

    // La bolsa se revisa contra el menú de este momento (el negocio pudo
    // cambiar un plato desde que se validó).
    const cartValidation = await refreshCartValidation(
      (businessId) => api.get<ApiEnvelope<BusinessDetail>>(`/public/businesses/${businessId}`),
      useCart.getState,
      { businessId: cart.businessId, lines: cart.lines },
    )
    if (cartValidation === 'invalid') {
      setError('Algunos productos de tu bolsa cambiaron. Revísalos antes de pagar.')
      setLoading(false)
      return
    }
    if (cartValidation === 'changed') {
      setError('Tu bolsa cambió mientras confirmábamos. Revísala y vuelve a tocar el botón.')
      setLoading(false)
      return
    }

    let gpsPayload: GpsValidationPayload | undefined

    // GPS antifraude: ubicación normal continúa, zona de advertencia va a
    // validación manual, y GPS fallido/incierto permite continuar con prepago.
    setLocating(true)
    try {
      const gps = await collectGpsValidation(selectedPayment, Boolean(options?.skipGps))
      if (gps.issue) {
        setGeoBlock(gps.issue)
        setLoading(false)
        return
      }
      gpsPayload = gps.payload
    } catch {
      // PERMISSION_DENIED / POSITION_UNAVAILABLE / TIMEOUT / sin API.
      setGeoBlock('unavailable')
      setLoading(false)
      return
    } finally {
      setLocating(false)
    }

    if (isOtherAccountIn(userId)) {
      stopForOther()
      return
    }

    // El total que se confirma es el del botón. Se pregunta aquí, lo más cerca posible del envío: los montos de la
    // pantalla se leyeron al abrirla, y una promo que se acabó o una tarifa nueva cobraban otra cosa sin avisar.
    const coordinates = deliveryCoordinates(deliveryMethod, selectedAddress, manualAddr)
    const request = quoteRequest({
      businessId: cart.businessId,
      deliveryMethod,
      coordinates,
      pickupTiming,
      lines: cart.lines,
    })
    const quote = async () =>
      (await ownApi.post<{ data: CheckoutQuote }>('/customer/checkout/quote', request)).data
    /** El de la cotización, tal cual: es el mismo que enseña el botón. */
    let confirmedTotal: string
    try {
      const fresh = await quote()
      if (!sameAmount(Number(fresh.total), total)) {
        showNewTotal(request, fresh)
        setLoading(false)
        return
      }
      confirmedTotal = fresh.total
    } catch (err) {
      if (err instanceof SessionChangedError) {
        stopForOther()
        return
      }
      setError(quoteProblem(err))
      setLoading(false)
      return
    }

    // Sin dirección guardada: persistir la ubicación capturada (mapa + referencia)
    // como "Casa" por defecto para reutilizarla. Best-effort: no bloquea el pedido.
    if (deliveryMethod === 'delivery' && !selectedAddress && manualAddr.coords && userId) {
      try {
        await saveAddress({
          userId,
          label: manualAddr.label,
          line: manualAddr.line,
          reference: manualAddr.reference,
          lat: manualAddr.coords.lat,
          lng: manualAddr.coords.lng,
          accuracyM: manualAddr.accuracyM,
        })
      } catch {
        // El pedido igual lleva las coordenadas; el guardado es secundario.
      }
    }

    const orderPayload = {
      businessId: cart.businessId,
      deliveryMethod,
      paymentIntent: selectedPayment,
      customerName: name.trim() || 'Cliente',
      customerPhone: phone,
      // En recojo NO se manda: el billete es un dato del sencillo que la caja
      // le adelanta al motorizado (0146), y en el mostrador no hay tal adelanto.
      // Mandarlo dispararia los topes R2/R3 de `create_customer_order` contra un
      // vuelto que la propia caja tiene.
      cashPayingWith:
        selectedPayment === 'pending_cash' && deliveryMethod !== 'pickup' ? paying : undefined,
      /*
        EL ÚNICO CAMPO DE LOGÍSTICA QUE SE ESCAPABA.
        Sus cinco vecinos —`deliveryReference`, `customerNotes`,
        `deliveryPointQuality`, `coordinates`— ya estaban gateados por método
        desde la 0219; este no, y el spec lo pedía explícitamente (§2.2). El
        resultado era que un pedido de mostrador se guardaba con la dirección de
        casa de quien lo hizo: un dato que nadie va a usar, que la ficha del
        tablero llegaba a pintar, y que no hay motivo para tener ahí.
      */
      deliveryAddress:
        deliveryMethod === 'delivery'
          ? (selectedAddress?.line ?? (manualAddr.line.trim() || undefined))
          : undefined,
      deliveryReference: deliveryMethod === 'delivery' ? state.reference : undefined,
      // Solo tiene sentido con delivery: en un recojo no hay motorizado que la
      // lea. `undefined` y no `''` para que el contrato la trate como ausente.
      customerNotes: deliveryMethod === 'delivery' ? customerNote.trim() || undefined : undefined,
      /*
        LA CALIDAD DEL PUNTO, no la del GPS de quien pide (0207).

        Sale de la dirección elegida —o de la que se acaba de escribir a mano—,
        y el pedido se la queda como foto: si el cliente corrige su dirección
        tres días después, el pedido de anteayer no cambia de historia.

        En pickup no se manda: no hay punto de entrega ni motorizado que lo lea.
      */
      ...(deliveryMethod === 'delivery'
        ? deliveryPointQuality(selectedAddress, manualAddr, new Date().toISOString())
        : {}),
      coordinates,
      gpsValidation: gpsPayload,
      // Obligatorio en recojo por contrato, prohibido en delivery. `null` (la
      // pregunta sin contestar) no llega aqui: `useCheckoutValidation` corta
      // antes con su propia falta.
      pickupTiming: deliveryMethod === 'pickup' ? (pickupTiming ?? undefined) : undefined,
      items: cart.lines.map((l) => ({
        menuItemId: l.itemId,
        quantity: l.quantity,
        note: l.note ?? undefined,
        modifiers: l.modifiers.map((m) => m.optionId),
      })),
      // Si al crearlo le sale otro, el servidor no crea nada (0316).
      expectedTotal: confirmedTotal,
    }

    if (!isCartUnchanged({ businessId: cart.businessId, lines: cart.lines }, useCart.getState())) {
      setError('Tu bolsa cambió mientras confirmábamos. Revísala y vuelve a tocar el botón.')
      setLoading(false)
      return
    }

    if (!enPantalla.current) return

    const next = await sendOrder(account, bagFingerprint(cart), orderServer(ownApi, orderPayload))
    if (next.do === 'open') triggerSubmittedSound()
    if (
      next.do === 'tell' &&
      next.error instanceof ApiError &&
      (await requote(next.error, request, quote))
    ) {
      setLoading(false)
      return
    }
    // `send`: el de antes ya había terminado, y este toque es un pedido nuevo.
    if (await follow(next)) await placeOrderOnce(options)
  }

  return {
    collectGpsValidation,
    placeOrder,
    seeOrders,
    allowAnother,
  }
}
