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
  forgetOrder,
  noteOrder,
  type OrderNote,
  type OrderSend,
  readOrderNote,
} from '@/features/checkout/lib/order-note'
import {
  type CheckoutQuote,
  deliveryCoordinates,
  quoteRequest,
} from '@/features/checkout/lib/quote'
import type { GeoBlockKind, GpsValidationPayload, OrderResult } from '@/features/checkout/types'
import { deliveryPointQuality } from '@/lib/address-record'
import { api, apiFor, isOtherAccountIn, NOT_SENT, SessionChangedError } from '@/lib/api'
import { clearSentCart, isSameBag, useCart } from '@/lib/cart'
import { isCartUnchanged, refreshCartValidation } from '@/lib/cart-refresh'
import { getLocationValidation, haversineKm } from '@/lib/coverage'
import { runExclusive } from '@/lib/run-exclusive'
import { createAudioTrigger } from '@/lib/sound'

/** Entró otra cuenta en este navegador, y el pedido ya había salido. Va con «Cambiar de cuenta», como `NOT_SENT`. */
export const SENT_BY_OTHER = 'Tu pedido sí se envió. Entra con tu cuenta para verlo.'

/** Lo mismo, cuando de un envío anterior no se supo la respuesta: ni salió ni no salió. Texto de Android. */
export const UNKNOWN_BY_OTHER = 'No sabemos si tu pedido anterior llegó'

/** No hubo respuesta. El siguiente toque va con la misma clave, así que no duplica. Texto de la app de negocios. */
const UNKNOWN =
  'No sabemos si el pedido entró. Vuelve a tocar el botón: si ya entró, no se duplica.'

/** La clave ya creó un pedido con otro cuerpo. */
function isKeyConflict(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.code === 'idempotency_conflict' ||
      (err.status === 409 && err.message.toLowerCase().includes('idempotency')))
  )
}

interface PlaceOrderOptions {
  paymentIntent?: PaymentIntent
  skipGps?: boolean
  verifiedPhone?: string
}

export interface CheckoutActions {
  getIdempotencyKey: () => string
  regenerateIdempotencyKey: () => string
  collectGpsValidation: (
    selectedPayment: PaymentIntent,
    skipGps: boolean,
  ) => Promise<{ payload?: GpsValidationPayload; issue?: GeoBlockKind }>
  placeOrder: (options?: {
    paymentIntent?: PaymentIntent
    skipGps?: boolean
    verifiedPhone?: string
  }) => Promise<void>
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

  const idempotencyKeyRef = useRef<string>(crypto.randomUUID())
  /** El último envío del que no se supo el resultado: quizá el pedido ya existe. Sale con esa misma clave. */
  const unresolvedRef = useRef<OrderNote | null>(null)

  function getIdempotencyKey(): string {
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = crypto.randomUUID()
    }
    return idempotencyKeyRef.current
  }

  function regenerateIdempotencyKey(): string {
    idempotencyKeyRef.current = crypto.randomUUID()
    return idempotencyKeyRef.current
  }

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

  /** Consta qué pasó con esa clave: el siguiente envío lleva otra. */
  function releaseKey() {
    forgetOrder(userId, getIdempotencyKey())
    unresolvedRef.current = null
    regenerateIdempotencyKey()
  }

  /**
   * El pedido ya existe. Si ahora hay otra cuenta en el navegador no se abre, porque es de quien lo hizo; y la bolsa que
   * salió se vacía igual: llena, se podía volver a enviar con otra clave. `sends`: lo que salió con esta clave. Si fueron
   * bolsas distintas no se sabe cuál es la del pedido, y la que hay se queda.
   */
  function openOrder(
    order: Pick<OrderResult, 'id' | 'shortId'>,
    sends: Pick<OrderSend, 'businessId' | 'lines'>[],
  ) {
    setConfirmed(order)
    const [sent, ...rest] = sends
    const onlyBag = sent && rest.every((other) => isSameBag(other, sent)) ? sent : null
    releaseKey()
    if (isOtherAccountIn(userId)) {
      setError(SENT_BY_OTHER)
      setLoading(false)
      if (onlyBag) clearSentCart({ businessId: onlyBag.businessId, lines: onlyBag.lines })
      return
    }
    // Lo que se puso después de enviar no salió: se queda.
    if (onlyBag && isSameBag(onlyBag, useCart.getState())) cart.clear()
    router.replace(`/pedido/${order.shortId}`)
  }

  /**
   * El pedido de un envío anterior. Si sigue vivo, es el que la persona quiere ver. Si ya se entregó o se canceló, ese
   * intento quedó resuelto y este toque es un pedido nuevo: `finished`, con la clave suelta y la bolsa como está. Si no
   * se puede saber, ni se abre ni se manda otro.
   */
  async function settle(
    ownApi: ApiClient,
    order: Pick<OrderResult, 'id' | 'shortId'> & { status?: string },
    sends: OrderSend[],
  ): Promise<'finished' | 'stopped'> {
    let { status } = order
    if (!status) {
      try {
        status = (await ownApi.get<{ status: string }>(`/public/orders/${order.shortId}`)).status
      } catch (err) {
        if (!(err instanceof SessionChangedError)) {
          stopUnknown()
          return 'stopped'
        }
      }
    }
    if (status && TERMINAL_STATUSES.some((terminal) => terminal === status)) {
      releaseKey()
      return 'finished'
    }
    openOrder({ id: order.id, shortId: order.shortId }, sends)
    return 'stopped'
  }

  /** No se sabe qué pasó con el envío. La clave se queda: el siguiente toque sigue con ella. */
  function stopUnknown() {
    if (isOtherAccountIn(userId)) {
      stopForOther()
      return
    }
    setError(UNKNOWN)
    setLoading(false)
  }

  /** Entró otra cuenta y este toque no envió nada. Con un envío anterior sin respuesta no se dice «No se envió». */
  function stopForOther() {
    setError(unresolvedRef.current ? UNKNOWN_BY_OTHER : NOT_SENT)
    setLoading(false)
  }

  /**
   * Con esta clave ya hay un pedido, pero de otro cuerpo, y el servidor no dice cuál es. Repetir lo que salió antes no
   * puede crear nada, porque la clave está usada: el servidor devuelve el pedido a quien le repite el cuerpo exacto.
   */
  async function replay(ownApi: ApiClient, note: OrderNote): Promise<'finished' | 'stopped'> {
    for (const send of note.sends) {
      try {
        const { data } = await ownApi.post<{ data: OrderResult }>(
          '/customer/orders',
          send.body,
          note.key,
        )
        // Sin su `status`: es el de cuando se creó.
        return await settle(ownApi, { id: data.id, shortId: data.shortId }, [send])
      } catch (err) {
        if (!isKeyConflict(err)) break
      }
    }
    stopUnknown()
    return 'stopped'
  }

  /**
   * ¿Qué fue del envío anterior sin respuesta? Vale también para el de antes de recargar.
   *
   * - `none`: no hay, o ya terminó. Este toque es un pedido nuevo.
   * - `pending`: no consta que exista. Se sigue con la misma clave, que no puede crear dos. También cuando el servidor
   *   no tiene esta ruta: ese 404 no dice nada del pedido.
   * - `stopped`: se abrió, o no se pudo averiguar y ya se dijo.
   *
   * Se pregunta antes de calcular el total: ese pedido pudo gastar la promo, y se avisaría de un cambio que no hay.
   */
  async function lookUpPrevious(ownApi: ApiClient): Promise<'none' | 'pending' | 'stopped'> {
    const previous = unresolvedRef.current ?? readOrderNote(userId)
    if (!previous) return 'none'
    unresolvedRef.current = previous
    idempotencyKeyRef.current = previous.key
    try {
      const { data } = await ownApi.get<{
        data: {
          state: string
          order: (Pick<OrderResult, 'id' | 'shortId'> & { status?: string }) | null
        }
      }>(`/customer/orders/attempts/${previous.key}`)
      if (data.order) {
        const result = await settle(ownApi, data.order, previous.sends)
        return result === 'finished' ? 'none' : result
      }
      if (data.state !== 'unknown') return 'pending'
    } catch (err) {
      if ((err instanceof ApiError || err instanceof ApiHttpError) && err.status === 404) {
        return 'pending'
      }
    }
    stopUnknown()
    return 'stopped'
  }

  async function placeOrderOnce(options?: PlaceOrderOptions) {
    // El pedido es de la cuenta que enseña esta pantalla: si al firmarlo la sesión ya es de otra, no sale (CAX-D-013).
    const ownApi = apiFor(userId)
    const triggerSubmittedSound = createAudioTrigger('orderSubmitted')
    const selectedPayment = options?.paymentIntent ?? payment
    const paying = payingAmount(cashChoice, cashCustom, { total, maxCashBill, maxChange })
    setError(null)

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

    if ((await lookUpPrevious(ownApi)) === 'stopped') return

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
    try {
      const { data: fresh } = await ownApi.post<{ data: CheckoutQuote }>(
        '/customer/checkout/quote',
        request,
      )
      if (Math.round(Number(fresh.total) * 100) !== Math.round(total * 100)) {
        acceptQuote(request, fresh)
        setError(`El total cambió a ${soles(Number(fresh.total))}. Revísalo y vuelve a confirmar.`)
        setLoading(false)
        return
      }
    } catch (err) {
      if (err instanceof SessionChangedError) {
        stopForOther()
        return
      }
      setError(
        err instanceof ApiError && err.status < 500
          ? (err.problem.detail ?? err.message)
          : 'No pudimos calcular tu pedido. Inténtalo de nuevo.',
      )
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
    }

    if (!isCartUnchanged({ businessId: cart.businessId, lines: cart.lines }, useCart.getState())) {
      setError('Tu bolsa cambió mientras confirmábamos. Revísala y vuelve a tocar el botón.')
      setLoading(false)
      return
    }

    if (!enPantalla.current) return

    const currentKey = getIdempotencyKey()
    const previous = unresolvedRef.current
    const send = { businessId: cart.businessId, lines: cart.lines, body: orderPayload }
    const note = { key: currentKey, sends: [...(previous?.sends ?? []), send] }
    noteOrder(userId, note)
    /** Este envío no creó nada: vuelve a constar solo el anterior, si lo hay. */
    const discardSend = () => {
      if (previous) noteOrder(userId, previous)
      else forgetOrder(userId, currentKey)
    }

    try {
      const res = await ownApi.post<{ data: OrderResult }>(
        '/customer/orders',
        orderPayload,
        currentKey,
      )
      if (previous) {
        // Con la clave de antes puede ser el pedido de antes, no este.
        const result = await settle(
          ownApi,
          { id: res.data.id, shortId: res.data.shortId },
          note.sends,
        )
        if (result === 'finished') await placeOrderOnce(options)
        return
      }
      triggerSubmittedSound()
      openOrder(res.data, note.sends)
    } catch (err) {
      if (err instanceof SessionChangedError) {
        discardSend()
        stopForOther()
        return
      }
      if (err instanceof ApiError) {
        if (isKeyConflict(err)) {
          // Con esta clave ya hay un pedido: el de un envío anterior. Mandar este con otra clave lo repetía.
          discardSend()
          unresolvedRef.current = previous ?? note
          let result = await lookUpPrevious(ownApi)
          if (result === 'pending') {
            result =
              (await replay(ownApi, unresolvedRef.current)) === 'finished' ? 'none' : 'stopped'
          }
          if (result === 'none') await placeOrderOnce(options)
          return
        }
        if (err.status >= 400 && err.status < 500) {
          // Este no creó nada. Del anterior no dice nada: con él pendiente, la clave se queda.
          discardSend()
          if (!previous) regenerateIdempotencyKey()
        }
        if (/bloquead/i.test(err.problem.detail ?? '')) {
          setLoading(false)
          setBlocked(true)
          return
        }
      }
      // 5xx / error de red -> conservar la clave (resultado desconocido)
      if (!(err instanceof ApiError) || err.status >= 500) {
        unresolvedRef.current = note
        stopUnknown()
        return
      }
      setError(err.problem.detail ?? err.message)
      if (err.status === 422 && err.code === 'validation_error') {
        await refreshCartValidation(
          (businessId) => api.get<ApiEnvelope<BusinessDetail>>(`/public/businesses/${businessId}`),
          useCart.getState,
          { businessId: cart.businessId, lines: cart.lines },
        )
      }
      setLoading(false)
    }
  }

  return {
    getIdempotencyKey,
    regenerateIdempotencyKey,
    collectGpsValidation,
    placeOrder,
  }
}
