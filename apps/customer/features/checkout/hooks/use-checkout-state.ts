'use client'

import {
  type DeliveryMethod,
  type PaymentIntent,
  type PickupTiming,
  pickupForcesPrepay,
} from '@tindivo/contracts'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AddressValue } from '@/components/address-fields'
import { EMPTY_ADDRESS } from '@/components/address-fields'
import { maxDeclarable as maxDeclarableCash } from '@/features/checkout/lib/cash'
import { effectivePayment } from '@/features/checkout/lib/payment-choice'
import { fetchLaunchPromo } from '@/features/checkout/lib/promo'
import {
  type CheckoutQuote,
  deliveryCoordinates,
  type QuoteRequest,
  quoteRequest,
} from '@/features/checkout/lib/quote'
import {
  type Address,
  type CashChoice,
  DEFAULT_MAX_CASH_BILL,
  DEFAULT_MAX_CHANGE,
  DEFAULT_PREPAY_THRESHOLD,
  DEFAULT_PREPAY_TIMERS,
  type GeoBlockKind,
  PROMO_DESCONOCIDA,
  type PrepayTimers,
  type PromoState,
} from '@/features/checkout/types'
import { pickDefaultAddress, SAVED_ADDRESS_COLUMNS } from '@/lib/address-record'
import { useBusinessOrdering } from '@/lib/business-ordering'
import { type CartState, useCart, useCartHydrated } from '@/lib/cart'
import { getLocationValidation, type LatLng } from '@/lib/coverage'
import {
  bandForPoint,
  type DeliveryBands,
  type DistanceBand,
  getDeliveryBands,
  getFarZones,
} from '@/lib/delivery-fee'
import { type GeoFix, getCurrentPositionHA } from '@/lib/geolocation'
import { getSupabaseBrowser } from '@/lib/supabase/client'

export interface CheckoutState {
  router: ReturnType<typeof useRouter>
  cart: CartState
  cartHydrated: boolean

  authReady: boolean
  setAuthReady: (v: boolean) => void
  userId: string | null
  setUserId: (v: string | null) => void
  phone: string
  setPhone: (v: string) => void
  verifiedPhone: string
  setVerifiedPhone: (v: string) => void
  name: string
  setName: (v: string) => void
  addresses: Address[]
  setAddresses: (v: Address[]) => void
  addressId: string | null
  setAddressId: (v: string | null) => void
  manualAddr: AddressValue
  setManualAddr: (v: AddressValue | ((prev: AddressValue) => AddressValue)) => void
  manualInside: boolean
  setManualInside: (v: boolean) => void

  step: 'delivery' | 'payment'
  setStep: (v: 'delivery' | 'payment') => void
  deliveryMethod: DeliveryMethod
  setDeliveryMethod: (v: DeliveryMethod) => void
  /**
   * CUANDO pasa el cliente por su recojo. `null` es «todavia no lo ha dicho», y
   * es el estado inicial A PROPOSITO: el checkout no puede elegir por el.
   *
   * De las dos respuestas, «ahora» es la que abre puertas —se salta el guard de
   * contraentrega y la llamada de la cajera, porque la persona esta delante—,
   * asi que arrancar preseleccionandola regalaria esa exencion a quien nunca
   * contesto la pregunta. Y arrancar en «mas tarde» seria mentir al reves:
   * empujaria al vecino que SI esta en el mostrador hacia el prepago.
   *
   * Se queda sin respuesta y el CTA la pide. Es un toque.
   */
  pickupTiming: PickupTiming | null
  setPickupTiming: (v: PickupTiming | null) => void

  payment: PaymentIntent
  setPayment: (v: PaymentIntent) => void
  cashChoice: CashChoice
  setCashChoice: (v: CashChoice) => void
  cashCustom: string
  setCashCustom: (v: string) => void
  /**
   * Nota libre para el MOTORIZADO —«toca el timbre dos veces», «hay perro»—.
   * Opcional: nunca bloquea el pedido. Viaja a `orders.customer_notes`, que la
   * app de motorizados ya pinta desde antes; lo que faltaba era escribirla.
   */
  customerNote: string
  setCustomerNote: (v: string) => void

  prepayThreshold: number
  setPrepayThreshold: (v: number) => void
  /**
   * Los dos plazos del prepago, para poder prometerlos ANTES de pedir. Salen de
   * `app_settings.timers`, no de una constante: ver `DEFAULT_PREPAY_TIMERS`.
   */
  prepayTimers: PrepayTimers
  maxCashBill: number
  setMaxCashBill: (v: number) => void
  maxChange: number
  setMaxChange: (v: number) => void
  refreshMaxChange: () => Promise<number>
  maxDeclarable: number
  prepayOnlyByRisk: boolean
  setPrepayOnlyByRisk: (v: boolean) => void
  /**
   * ¿Puede este cliente pagar contraentrega sin prepago? Lo decide la DB
   * (`current_customer_trusted_for_contraentrega`, migración 0171), no el
   * navegador: cuentan las entregas de su cuenta, las de su teléfono verificado
   * en v2 —incluidos los pedidos que tomó la cajera— y las del v1 congeladas en
   * el directorio. Antes esto era un `count` de pedidos propios `delivered`, que
   * en el piloto casi nadie tiene.
   */
  hasDeliveryHistory: boolean
  setHasDeliveryHistory: (v: boolean) => void
  /**
   * Promo de envío gratis del lanzamiento (0187). Lo decide la DB
   * (`current_customer_promo_free_delivery`), no el navegador. Es SOLO para
   * pintar: quien la aplica y reserva el cupo es `create_customer_order`.
   */
  promo: PromoState
  setPromo: (v: PromoState) => void

  locating: boolean
  setLocating: (v: boolean) => void
  loading: boolean
  setLoading: (v: boolean) => void
  error: string | null
  setError: (v: string | null) => void
  /** El pedido ya existe y la pantalla está de salida. `shortId: null`: no se sabe cuál es, y va a «Mis pedidos». */
  confirmed: { shortId: string | null } | null
  setConfirmed: (v: { shortId: string | null } | null) => void
  blocked: boolean
  setBlocked: (v: boolean) => void
  geoBlock: GeoBlockKind | null
  setGeoBlock: (v: GeoBlockKind | null) => void
  showOtpSheet: boolean
  setShowOtpSheet: (v: boolean) => void

  subtotal: number
  deliveryFee: number
  /** Lo que costaría el envío sin la promo. Para el tachado. */
  nominalDeliveryFee: number
  promoApplies: boolean
  /**
   * ¿Esta bolsa concreta se lleva el envío gratis de un plato (0227/0228)? A
   * diferencia de `promo` (lanzamiento, por cuenta), esta depende de qué hay en
   * la bolsa y de qué día es hoy, no de la cuenta. Se pinta aparte porque el
   * aviso que le corresponde es distinto: no hay "reason" con cupos ni ventana.
   */
  itemPromoApplies: boolean
  distanceBand: DistanceBand
  total: number
  /** El servidor dio otro total para ese pedido: desde aquí se enseñan sus montos, y no los calculados al abrir. */
  acceptQuote: (request: QuoteRequest, quote: CheckoutQuote) => void
  isNewUser: boolean
  exceedsCashCap: boolean
  isBlocked: boolean
  mustPrepay: boolean
  prepayReason: string | null

  /**
   * Ventana de entrega que promete el negocio, en minutos, o `null` si no la
   * tiene puesta. Sale de la MISMA respuesta que ya se pedía para saber si el
   * negocio acepta pedidos web: cero peticiones nuevas.
   */
  eta: { min: number; max: number } | null

  /**
   * Si ESTE negocio acepta recojo. Sale de la misma respuesta que `eta`, o sea
   * cero peticiones nuevas.
   *
   * Gobierna si el selector Delivery/Recojo se pinta. Antes ese selector colgaba
   * solo de `PICKUP_ENABLED`, que es global: se enseñaba en todos los negocios,
   * aceptaran recojo o no.
   *
   * MIENTRAS LA RESPUESTA NO LLEGA SE CREE A LA BOLSA, y esto es una corrección
   * de lo que decía antes esta nota. Decía que `false` era el lado seguro —
   * esconder de más se arregla en medio segundo, enseñar de más acaba en 409—.
   * Dejó de ser verdad en cuanto el método pasó a elegirse en la carta: si el
   * cliente ya venía en recojo, esconder el selector durante el salto a la API
   * (470–750 ms de piso) deja en pantalla «¿Vas al local ahora?» SIN los
   * dos botones encima, o sea una pregunta huérfana y ninguna forma de volver a
   * delivery. Peor que el riesgo que evitaba.
   *
   * Y el riesgo no queda suelto: una bolsa solo puede venir en recojo si la
   * ficha del negocio ofreció el canal, el efecto de más abajo la corrige en
   * cuanto llega la respuesta, y el guard 409 del API sigue siendo el suelo.
   */
  acceptsPickup: boolean

  selectedAddress: Address | undefined
  reference: string
  line: string
  reloadAddresses: () => Promise<void>

  /**
   * Se lleva la lectura de GPS que ya está en curso desde que se montó el
   * checkout, si la hay, y libera el hueco para que la siguiente vez arranque
   * una nueva. Sigue siendo una lectura EN VIVO de esta sesión de checkout
   * (DECISIONS.md §8) — lo único que cambia es cuándo se pidió, no qué se
   * captura ni qué decide el servidor. Ver el efecto que la arma más abajo.
   */
  takePrefetchedGpsFix: (timeoutMs: number) => Promise<GeoFix>
}

export function useCheckoutState(): CheckoutState {
  const router = useRouter()
  const cart = useCart()
  const cartHydrated = useCartHydrated()

  const [authReady, setAuthReady] = useState(false)
  const [addresses, setAddresses] = useState<Address[]>([])
  const [addressId, setAddressId] = useState<string | null>(null)
  const [manualAddr, setManualAddr] = useState<AddressValue>(EMPTY_ADDRESS)
  const [manualInside, setManualInside] = useState(true)
  const [userId, setUserId] = useState<string | null>(null)
  const [phone, setPhone] = useState('')
  const [name, setName] = useState('')
  const [verifiedPhone, setVerifiedPhone] = useState('')
  const [step, setStep] = useState<'delivery' | 'payment'>('delivery')
  /**
   * EL MÉTODO YA NO ES ESTADO DE ESTA PANTALLA: es de la bolsa.
   *
   * Tenía aquí su `useState`, y por eso la elección no existía hasta el último
   * paso. El gate del carrito no podía consultarla —exigía domicilio siempre, a
   * todo el mundo— y la cabecera del negocio no tenía nada que enseñar. Subirla
   * al store no cambia esta pantalla (el selector sigue aquí y sigue mandando),
   * pero deja que la conteste quien llega decidido y que la lean los pasos que
   * ocurren antes.
   */
  const deliveryMethod = cart.deliveryMethod
  const setDeliveryMethod = cart.setDeliveryMethod
  const [pickupTiming, setPickupTiming] = useState<PickupTiming | null>(null)
  /** CÓMO PAGA TAMBIÉN ES DE LA BOLSA, por lo mismo que el método: aquí se perdía al salir y volver. */
  const { paymentChoice, setPaymentChoice } = cart
  const setPayment = useCallback(
    (intent: PaymentIntent) => setPaymentChoice({ intent }),
    [setPaymentChoice],
  )
  const setCashChoice = useCallback(
    (cash: CashChoice) => setPaymentChoice({ cash }),
    [setPaymentChoice],
  )
  const setCashCustom = useCallback(
    (cashCustom: string) => setPaymentChoice({ cashCustom }),
    [setPaymentChoice],
  )
  const cashChoice = paymentChoice?.cash ?? 'exact'
  const cashCustom = paymentChoice?.cashCustom ?? ''
  const [customerNote, setCustomerNote] = useState('')
  const [geoBlock, setGeoBlock] = useState<GeoBlockKind | null>(null)
  const [prepayThreshold, setPrepayThreshold] = useState(DEFAULT_PREPAY_THRESHOLD)
  const [prepayTimers, setPrepayTimers] = useState<PrepayTimers>({ ...DEFAULT_PREPAY_TIMERS })
  const [maxCashBill, setMaxCashBill] = useState(DEFAULT_MAX_CASH_BILL)
  const [maxChange, setMaxChange] = useState(DEFAULT_MAX_CHANGE)
  const [prepayOnlyByRisk, setPrepayOnlyByRisk] = useState(false)
  const [hasDeliveryHistory, setHasDeliveryHistory] = useState(false)
  const [promo, setPromo] = useState<PromoState>(PROMO_DESCONOCIDA)
  const [itemPromoApplies, setItemPromoApplies] = useState(false)
  const [locating, setLocating] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<CheckoutState['confirmed']>(null)
  const [blocked, setBlocked] = useState(false)
  const [showOtpSheet, setShowOtpSheet] = useState(false)
  const [bands, setBands] = useState<DeliveryBands>({ near: 2.0, far: 2.5 })
  const [farZones, setFarZones] = useState<LatLng[][]>([])

  useEffect(() => {
    getDeliveryBands().then(setBands)
    getFarZones().then(setFarZones)
  }, [])

  /**
   * ADELANTA EL GPS ANTIFRAUDE AL MONTAR EL CHECKOUT, NO AL TOCAR CONFIRMAR.
   *
   * Antes `collectGpsValidation` (`use-checkout-actions.ts`) pedía la posición
   * recién al enviar el pedido: hasta `location_validation.timeoutMs` (15 s en
   * prod, `0086`/`0087`) de "Verificando tu ubicación…" en el peor momento
   * posible, justo cuando el cliente ya revisó todo y quiere que se vaya.
   *
   * Lo que se guarda y se valida NO cambia: sigue siendo una lectura de GPS en
   * vivo de ESTA sesión de checkout (DECISIONS.md §8, "GPS en vivo al momento
   * de pedir") — nunca la dirección guardada ni una posición vieja de otra
   * pantalla. Lo único que se mueve es CUÁNDO arranca `getCurrentPosition`: en
   * cuanto se abre el checkout, mientras el cliente todavía elige método de
   * pago, así que casi siempre ya resolvió para cuando toca Confirmar.
   *
   * `.catch(() => {})` es un observador aparte, no un reemplazo: la promesa
   * real que guarda el ref sigue rechazando para quien la espere de verdad
   * (`takePrefetchedGpsFix`). Sin este observador, un cliente que abandona el
   * checkout sin pagar y cuyo GPS falla dejaría un rechazo sin capturar en la
   * consola — ruido, no un bug funcional.
   */
  const gpsPrefetchRef = useRef<Promise<GeoFix> | null>(null)
  useEffect(() => {
    let cancelled = false
    getLocationValidation().then((cfg) => {
      if (cancelled) return
      const fix = getCurrentPositionHA(cfg.timeoutMs)
      fix.catch(() => {})
      gpsPrefetchRef.current = fix
    })
    return () => {
      cancelled = true
    }
  }, [])

  /**
   * Se lleva lo que haya en curso y vacía el hueco: un segundo intento de pago
   * (tras un error de otro tipo) pide una lectura nueva, igual que hacía
   * `getCurrentPositionHA` llamado directo antes de este cambio.
   */
  const takePrefetchedGpsFix = useCallback((timeoutMs: number): Promise<GeoFix> => {
    const fix = gpsPrefetchRef.current
    gpsPrefetchRef.current = null
    return fix ?? getCurrentPositionHA(timeoutMs)
  }, [])

  // Clave estable de qué hay en la bolsa: `cart.lines` es un array nuevo en
  // cada render, así que depender de él directo dispararía la RPC de abajo sin
  // que la bolsa haya cambiado de verdad.
  const cartItemIdsKey = cart.lines.map((l) => l.itemId).join(',')

  /**
   * ¿Esta bolsa se lleva el envío gratis de un plato? (0227/0228)
   *
   * SOLO PARA PINTAR, igual que `promo` unas líneas más abajo: quien decide el
   * precio de verdad es `create_customer_order`, y esta RPC —`cart_item_free_delivery`—
   * es un espejo exacto de ese guard, no una segunda fuente de verdad. Un
   * `true` obsoleto aquí no regala nada; el servidor vuelve a evaluar la bolsa
   * en la creación.
   *
   * Fuera de `delivery`, o sin bolsa, ni se llama: ahí el envío ya es S/0 o no
   * hay nada que cobrar, y llamar igual sería una vuelta a la red que no cambia
   * la pantalla. Ante fallo de red queda en `false`, el lado seguro — mismo
   * criterio que `promo`.
   */
  useEffect(() => {
    const itemIds = cartItemIdsKey ? cartItemIdsKey.split(',') : []
    if (deliveryMethod !== 'delivery' || !cart.businessId || itemIds.length === 0) {
      setItemPromoApplies(false)
      return
    }
    let on = true
    getSupabaseBrowser()
      .rpc('cart_item_free_delivery', {
        p_business_id: cart.businessId,
        p_item_ids: itemIds,
      })
      .then(({ data, error }) => {
        if (!on) return
        if (error) {
          console.error('[checkout] envío gratis por plato:', error.message)
          setItemPromoApplies(false)
          return
        }
        setItemPromoApplies(data === true)
      })
    return () => {
      on = false
    }
  }, [deliveryMethod, cart.businessId, cartItemIdsKey])

  /**
   * Volver a delivery borra la respuesta del recojo.
   *
   * Vive aquí y no en el `onClick` del botón porque el contrato prohíbe mandar
   * `pickupTiming` en un delivery (422), y un estado que sobreviva al cambio de
   * método es exactamente cómo se cuela: el cliente prueba «Recojo · ahora»,
   * vuelve a «Delivery», y el pedido sale con una respuesta que ya no significa
   * nada. Derivarlo del método hace que el caso no pueda existir.
   */
  useEffect(() => {
    if (deliveryMethod !== 'pickup') setPickupTiming(null)
  }, [deliveryMethod])

  const selectedAddress = addresses.find((a) => a.id === addressId)

  const distanceBand = useMemo((): DistanceBand => {
    const coords =
      selectedAddress &&
      selectedAddress.coordinates_lat != null &&
      selectedAddress.coordinates_lng != null
        ? { lat: selectedAddress.coordinates_lat, lng: selectedAddress.coordinates_lng }
        : manualAddr.coords
    return bandForPoint(coords, farZones)
  }, [selectedAddress, manualAddr.coords, farZones])

  // Los montos del servidor, mientras el pedido sea el que él calculó.
  const [quoted, setQuoted] = useState<{ key: string; quote: CheckoutQuote } | null>(null)
  const quoteKey = JSON.stringify(
    quoteRequest({
      businessId: cart.businessId,
      deliveryMethod,
      coordinates: deliveryCoordinates(deliveryMethod, selectedAddress, manualAddr),
      pickupTiming,
      lines: cart.lines,
    }),
  )
  const quote = quoted?.key === quoteKey ? quoted.quote : null

  const acceptQuote = useCallback((request: QuoteRequest, fresh: CheckoutQuote) => {
    setQuoted({ key: JSON.stringify(request), quote: fresh })
    // Lo que se leyó al abrir ya no vale: si no, al tocar la bolsa volvería el total de antes.
    const { applies, reason } = fresh.freeDelivery
    setItemPromoApplies(applies && reason === 'dish')
    setPromo((prev) => ({ ...prev, eligible: applies && reason === 'launch_promo' }))
    void fetchLaunchPromo().then((now) => now && setPromo(now))
  }, [])

  const subtotal = quote ? Number(quote.subtotal) : cart.subtotal()

  /** Tarifa que corresponde al pin, ANTES de la promo. Se pinta tachada. */
  const nominalDeliveryFee = quote
    ? Number(quote.nominalDeliveryFee)
    : deliveryMethod === 'pickup'
      ? 0
      : distanceBand === 'far'
        ? bands.far
        : bands.near

  /**
   * Promo de lanzamiento (0187): el envío va por cuenta de Tindivo.
   *
   * Solo aplica a `delivery`. En pickup el envío ya es 0 y regalar lo que es
   * gratis quemaría el cupo del cliente — el servidor lo excluye igual, esto es
   * para que la pantalla no diga "GRATIS por la promo" cuando no lo es.
   */
  const promoApplies = quote
    ? quote.freeDelivery.applies
    : (promo.eligible || itemPromoApplies) &&
      deliveryMethod === 'delivery' &&
      nominalDeliveryFee > 0
  const deliveryFee = promoApplies ? 0 : nominalDeliveryFee
  const total = useMemo(
    () => Math.round((subtotal + deliveryFee) * 100) / 100,
    [subtotal, deliveryFee],
  )
  // 0211: un cliente sin historial YA NO se fuerza a prepago aquí. El GPS en
  // vivo (que solo se captura al confirmar, en `use-checkout-actions.ts`) puede
  // abrirle "al recibir" con una llamada de validación de respaldo — algo que
  // el navegador no puede saber ANTES de que el cliente elija y confirme.
  // `create_customer_order` es quien de verdad decide (DECISIONS.md §8): si el
  // GPS no cae en San Jacinto, el servidor rechaza igual y el error ya sabe
  // mostrarse (`use-checkout-actions.ts`, catch de `placeOrder`). Silencioso a
  // propósito, como el resto de los gatillos de `validando` (ráfagas, picos):
  // ninguno se anticipa en el checkout, todos se resuelven al confirmar.
  const isNewUser = !hasDeliveryHistory
  const exceedsCashCap = total > prepayThreshold
  const isBlocked = prepayOnlyByRisk
  /**
   * El TERCER motivo para prepagar, y el único que no habla de la cuenta ni del
   * monto sino del canal: un recojo para más tarde se cocina sin nadie delante
   * y sin caja a la que cobrarle. Ver `pickupForcesPrepay`.
   */
  const forzadoPorRecojo = pickupForcesPrepay(deliveryMethod, pickupTiming)

  const mustPrepay = exceedsCashCap || isBlocked || forzadoPorRecojo

  // Se calcula en cada render y no con un efecto que corrige después: así no hay un instante en que se vea o se pueda
  // enviar un pago que este pedido no admite, ni se pierde lo que el cliente eligió.
  const payment = effectivePayment(paymentChoice, mustPrepay)

  // Máximo declarable = mín(billete máximo, total + vuelto máximo). La fórmula
  // vive en `lib/cash.ts` con el resto de la regla del vuelto.
  const maxDeclarable = useMemo(
    () => maxDeclarableCash({ total, maxCashBill, maxChange }),
    [maxCashBill, maxChange, total],
  )

  /**
   * Por qué este pedido no puede pagarse al recibir.
   *
   * Las tres frases evitan la palabra «contraentrega». Es vocabulario interno
   * —lo usan la caja, el motorizado y las RPC— y en esta pantalla las opciones
   * se llaman «al recibir»: dos nombres para lo mismo, a dos dedos de
   * distancia, obligan al cliente a deducir que son sinónimos.
   *
   * La del umbral nombra el ENVÍO a propósito. `exceedsCashCap` compara contra
   * `total`, que lleva el delivery dentro —y el servidor hace lo mismo
   * (`v_order_amount + v_delivery_fee > v_threshold`)—, así que una bolsa de
   * S/79 con S/2 de envío obliga a prepagar mientras el cartel decía «pedidos
   * mayores a S/80». El cliente miraba su bolsa, veía 79, y no le cuadraba.
   *
   * La del bloqueo no acusa ni explica el motivo —es antifraude— pero deja una
   * puerta: sin ella, «tu cuenta tiene restringido» es un callejón sin salida
   * escrito en pasiva.
   *
   * `isNewUser` YA NO aparece aquí (0211): un cliente nuevo puede intentar «al
   * recibir» sin que el grupo se pinte bloqueado, así que no hay bandera de
   * motivo que mostrar para ese caso — el servidor decide al confirmar.
   */
  const prepayReason = isBlocked
    ? 'Por ahora tus pedidos van con pago adelantado. Si crees que es un error, escríbenos.'
    : forzadoPorRecojo
      ? // VA ANTES QUE LA DEL TOPE, y no por gravedad: por lo que el cliente
        // puede hacer con ella. Si las dos aplican, ninguna se resuelve sola
        // —quitar un producto no levanta la regla del recojo, ni al revés—,
        // así que gana la que explica POR QUÉ el canal funciona así, que
        // además es la que acaba de contestar de un toque.
        // Dice qué gana él («te lo guardamos listo»), no solo qué se le exige.
        'Como pasas más tarde, el pago va adelantado: preparamos tu pedido cuando confirmemos el pago y te lo guardamos listo.'
      : exceedsCashCap
        ? `Tu total con envío pasa de S/${prepayThreshold}, así que el pago va adelantado.`
        : null

  // Modo catálogo: el negocio no acepta pedidos web — el pedido va por WhatsApp
  // desde su página. Cubre deep-links a /checkout y carritos persistidos de un
  // negocio que cambió de modo (el guard 409 del API es la última línea).
  const ordering = useBusinessOrdering(cartHydrated ? cart.businessId : null)
  useEffect(() => {
    if (!cartHydrated || confirmed) return
    if (ordering.info?.mode === 'whatsapp' && cart.businessId) {
      router.replace(`/negocio/${cart.businessId}`)
    }
  }, [cartHydrated, confirmed, ordering.info, cart.businessId, router])

  /**
   * UN RECOJO CONTRA UN NEGOCIO QUE NO ACEPTA RECOJOS SE DESHACE SOLO.
   *
   * El método se persiste con la bolsa, así que sobrevive a que el admin apague
   * `accepts_web_pickup` entre dos sesiones —y `DECISIONS.md` dice que el piloto
   * se abre y se cierra restaurante por restaurante, o sea que va a pasar—. Sin
   * esto el cliente llega hasta el último toque y recibe un 409 del API sobre
   * algo que él no eligió mal: lo eligió cuando sí valía.
   *
   * Se corrige aquí y no solo escondiendo el selector porque la bolsa ya venía
   * con la respuesta puesta: no pintar el botón deja el estado malo intacto.
   */
  useEffect(() => {
    if (!ordering.info || confirmed) return
    if (deliveryMethod === 'pickup' && !ordering.info.acceptsPickup) {
      setDeliveryMethod('delivery')
    }
  }, [ordering.info, deliveryMethod, setDeliveryMethod, confirmed])

  // Una sola query para las configuraciones globales que necesita esta pantalla
  // — no un round-trip por cada una. `max_change` ya no está aquí: lo pone la
  // caja del negocio.
  //
  // `timers` entró con la `0193`, que lo añadió a la whitelist `as_public_read`.
  // Sin esa migración esta fila vuelve VACÍA en silencio —sin error, sin fila— y
  // los plazos se quedarían en el fallback para siempre.
  useEffect(() => {
    getSupabaseBrowser()
      .from('app_settings')
      .select('key, value')
      .in('key', ['prepay_threshold', 'max_cash_bill', 'timers'])
      .then(({ data }) => {
        for (const row of data ?? []) {
          const raw = row.value
          // `timers` es un objeto, no un escalar: se trata antes de la coerción
          // numérica de abajo, que lo convertiría en `NaN` y lo descartaría.
          if (row.key === 'timers') {
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
              const t = raw as Record<string, unknown>
              const min = (k: string, porDefecto: number) => {
                const n = typeof t[k] === 'number' ? (t[k] as number) : Number(t[k])
                return Number.isFinite(n) && n > 0 ? n : porDefecto
              }
              setPrepayTimers({
                acceptance: min('acceptanceMinutes', DEFAULT_PREPAY_TIMERS.acceptance),
                payment: min('paymentMinutes', DEFAULT_PREPAY_TIMERS.payment),
              })
            }
            continue
          }
          const v = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : null
          if (!v || !Number.isFinite(v)) continue
          if (row.key === 'prepay_threshold') setPrepayThreshold(v)
          else if (row.key === 'max_cash_bill') setMaxCashBill(v)
        }
      })
  }, [])

  // El techo de vuelto es de la noche y del negocio, no una constante global.
  // Se pregunta por RPC en vez de leer `business_service_days` directo para que
  // el fallback a `app_settings.max_change` lo resuelva el mismo código que usa
  // `create_customer_order`: si el cliente lo calculara por su cuenta podría
  // habilitar un chip que el servidor luego rechaza.
  //
  // Cero es una respuesta válida —"hoy solo pago exacto"—, así que el guard es
  // `Number.isFinite`, nunca un `if (v)` que lo confundiría con "no llegó".
  const refreshMaxChange = useCallback(async (): Promise<number> => {
    if (!cartHydrated || !cart.businessId) return maxChange
    try {
      const { data, error: rpcErr } = await getSupabaseBrowser().rpc('effective_max_change', {
        p_business_id: cart.businessId,
      })
      if (rpcErr) return maxChange
      const v = typeof data === 'number' ? data : Number(data)
      if (Number.isFinite(v)) {
        setMaxChange(v)
        return v
      }
      return maxChange
    } catch {
      return maxChange
    }
  }, [cartHydrated, cart.businessId, maxChange])

  useEffect(() => {
    if (!cartHydrated || !cart.businessId) return
    let cancelled = false
    getSupabaseBrowser()
      .rpc('effective_max_change', { p_business_id: cart.businessId })
      .then(({ data, error: rpcErr }) => {
        if (cancelled || rpcErr) return
        const v = typeof data === 'number' ? data : Number(data)
        if (Number.isFinite(v)) setMaxChange(v)
      })
    return () => {
      cancelled = true
    }
  }, [cartHydrated, cart.businessId])

  // A quien no eligió nada y vio «antes de recibir» marcado se le guarda como su elección: si la obligación se levanta,
  // pasarlo solo a efectivo sería cambiarle el pago sin avisar. Lo que ya eligió no se pisa. Con `authReady`, porque
  // antes de eso `checkout/page.tsx` no enseña la pantalla, y con la bolsa llena, porque al vaciarla tras el pedido se
  // le quedaría al siguiente.
  //
  // `isNewUser`/`hasDeliveryHistory` NO alimentan `mustPrepay` (0211): un cliente sin historial puede elegir «al
  // recibir» y el servidor decide al confirmar, con el GPS que recién ahí se captura (`use-checkout-actions.ts`).
  const bolsaVacia = cart.count() === 0
  useEffect(() => {
    if (authReady && mustPrepay && !bolsaVacia && !paymentChoice) {
      setPaymentChoice({ intent: 'prepaid' })
    }
  }, [authReady, mustPrepay, bolsaVacia, paymentChoice, setPaymentChoice])

  const reference =
    deliveryMethod === 'delivery' ? (selectedAddress?.reference ?? manualAddr.reference) : ''
  const line = deliveryMethod === 'delivery' ? (selectedAddress?.line ?? manualAddr.line) : ''

  const reloadAddresses = useCallback(async () => {
    const { data: addrs } = await getSupabaseBrowser()
      .from('customer_addresses')
      .select(SAVED_ADDRESS_COLUMNS)
      .order('is_default', { ascending: false })
    setAddresses((addrs ?? []) as CheckoutState['addresses'])
    setAddressId((prev) => prev ?? pickDefaultAddress(addrs ?? [])?.id ?? null)
  }, [])

  return {
    router,
    cart,
    cartHydrated,
    authReady,
    setAuthReady,
    userId,
    setUserId,
    phone,
    setPhone,
    verifiedPhone,
    setVerifiedPhone,
    name,
    setName,
    addresses,
    setAddresses,
    addressId,
    setAddressId,
    manualAddr,
    setManualAddr,
    manualInside,
    setManualInside,
    step,
    setStep,
    deliveryMethod,
    setDeliveryMethod,
    pickupTiming,
    setPickupTiming,
    payment,
    setPayment,
    cashChoice,
    setCashChoice,
    cashCustom,
    setCashCustom,
    customerNote,
    setCustomerNote,
    prepayThreshold,
    setPrepayThreshold,
    prepayTimers,
    maxCashBill,
    setMaxCashBill,
    maxChange,
    setMaxChange,
    refreshMaxChange,
    maxDeclarable,
    prepayOnlyByRisk,
    setPrepayOnlyByRisk,
    hasDeliveryHistory,
    setHasDeliveryHistory,
    promo,
    setPromo,
    itemPromoApplies,
    locating,
    setLocating,
    loading,
    setLoading,
    error,
    setError,
    confirmed,
    setConfirmed,
    blocked,
    setBlocked,
    geoBlock,
    setGeoBlock,
    showOtpSheet,
    setShowOtpSheet,
    subtotal,
    deliveryFee,
    nominalDeliveryFee,
    promoApplies,
    distanceBand,
    total,
    acceptQuote,
    isNewUser,
    exceedsCashCap,
    isBlocked,
    mustPrepay,
    prepayReason,
    eta:
      ordering.info?.etaMin != null && ordering.info?.etaMax != null
        ? { min: ordering.info.etaMin, max: ordering.info.etaMax }
        : null,
    acceptsPickup: ordering.info ? ordering.info.acceptsPickup : deliveryMethod === 'pickup',
    selectedAddress,
    reference,
    line,
    reloadAddresses,
    takePrefetchedGpsFix,
  }
}
