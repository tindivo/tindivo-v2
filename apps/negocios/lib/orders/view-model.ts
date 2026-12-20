// Capa de mapeo: fila de `orders` (backend) → view-model que consumen las cards
// y el detalle del dashboard. Aquí vive la lógica de columnas, buffer gradual y
// la generalización de pagos (Yape/Plin → "billetera digital").

import type { OrderStatus } from '@tindivo/contracts'

export type UiSource = 'web' | 'manual'
export type UiPayment = 'pending_cash' | 'pending_wallet' | 'prepaid' | 'pending_mixed'
export type UiState =
  | 'pending_acceptance'
  | 'awaiting_payment'
  | 'validando'
  | 'cooking'
  | 'buffer_p1'
  | 'buffer_p2'
  | 'buffer_p3'
  | 'heading'
  | 'waiting'
  /** Recojo: la bolsa esta en el mostrador y falta que venga el cliente. */
  | 'awaiting_customer'
  | 'picked_up'
  | 'delivered'
  | 'cancelled'
export type OrderColumn = 'nuevos' | 'cocina' | 'reparto' | 'entregados'

/** Columnas a traer de `orders` para el kanban (incl. nombre del motorizado). */
export const ORDER_SELECT =
  'id,short_id,status,source,customer_name,customer_phone,delivery_address,delivery_reference,delivery_method,' +
  'order_amount,delivery_fee,payment_intent,payment_proof_status,comprobante_prepago_url,proof_attempt,' +
  'prep_time_minutes,estimated_ready_at,prep_extension_count,' +
  'ready_early_used,ready_early_at,' +
  'client_pays_with,change_to_give,' +
  'yape_amount,cash_amount,requires_validation,validation_reason_code,risk_flags,' +
  'driver_id,created_at,pending_acceptance_at,awaiting_payment_at,validating_at,' +
  'waiting_driver_at,picked_up_at,ready_for_pickup_at,pickup_timing,tracking_link_sent_at,' +
  'payment_verified_at,payment_real,' +
  'delivered_at,cancelled_at,cancel_note,cancel_reason,updated_at,' +
  'tindivo_commission,commission_amount,delivery_fee_charged,' +
  'driver:drivers(full_name)'

/**
 * Estados en los que un pedido manual todavia admite edicion (0190). El techo
 * es picked_up: ahi advance_order congela la comision y el envio.
 */
const EDITABLE_STATES = new Set<string>([
  'preparing',
  'waiting_driver',
  'heading_to_restaurant',
  'waiting_at_restaurant',
])

const limaTime = new Intl.DateTimeFormat('es-PE', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'America/Lima',
})

function fmtTime(iso: string | null): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? limaTime.format(t) : null
}

export interface OrderRow {
  id: string
  short_id: string
  status: OrderStatus
  source: string
  customer_name: string | null
  customer_phone: string | null
  delivery_address: string | null
  delivery_reference: string | null
  delivery_method: string
  order_amount: number
  delivery_fee: number
  payment_intent: string
  payment_proof_status: string | null
  comprobante_prepago_url: string | null
  proof_attempt?: number | null
  prep_time_minutes: number | null
  estimated_ready_at: string | null
  prep_extension_count: number | null
  ready_early_used: boolean | null
  ready_early_at: string | null
  client_pays_with: number | null
  change_to_give: number | null
  yape_amount: number | null
  cash_amount: number | null
  requires_validation: boolean | null
  validation_reason_code: string | null
  risk_flags: Record<string, unknown> | null
  driver_id: string | null
  created_at: string
  pending_acceptance_at: string | null
  awaiting_payment_at: string | null
  validating_at: string | null
  waiting_driver_at: string | null
  picked_up_at: string | null
  ready_for_pickup_at: string | null
  pickup_timing: string | null
  tracking_link_sent_at: string | null
  payment_verified_at: string | null
  payment_real: string | null
  delivered_at: string | null
  cancelled_at: string | null
  cancel_note: string | null
  cancel_reason: string | null
  updated_at: string
  tindivo_commission?: number | null
  commission_amount?: number | null
  delivery_fee_charged?: number | null
  driver?: { full_name: string | null } | null
}

export interface OrderVM {
  rowId: string
  id: string
  source: UiSource
  payment: UiPayment
  /** El estado CANÓNICO, no un string suelto: es lo que hace exhaustivo a
   *  `getColumn` y lo que rompe la compilación si el enum crece. */
  status: OrderStatus
  state: UiState
  customer: string | null
  phone: string | null
  addressRef: string | null
  /**
   * La dirección FORMAL, y solo cuando existe de verdad.
   *
   * En los pedidos manuales `create_business_manual_order` mete el relleno
   * `'Pedido manual'` en `delivery_address` (la cajera escribe una sola línea, y
   * esa va a `delivery_reference`), así que la columna nunca es `NULL` y no se
   * puede preguntar por ella para saber si hay dirección. `motorizados` ya
   * tropezó con esto y lo tapa en el JSX (`destination-card.tsx`); aquí se
   * normaliza en el mapeo, que es donde el relleno deja de existir para el resto
   * de la app.
   *
   * En los pedidos online SÍ es la dirección que puso el cliente, y entonces la
   * tarjeta enseña las dos líneas: dirección + referencia.
   */
  address: string | null
  method: 'delivery' | 'pickup'
  total: number
  amount: number
  subtotal: number
  deliveryFee: number
  countdownSec: number
  prepMinutes: number | null
  minutesLeft: number | null
  /** Segundos con signo entre `now` y `estimated_ready_at`. Positivo = tiempo restante, negativo = retraso. */
  readySec: number | null
  /** Recojo: segundos que la bolsa lleva esperando en el mostrador. */
  waitingCustomerSec: number | null
  /** Recojo: 'now' (cliente delante) o 'later'. `null` en delivery y en manual. */
  pickupTiming: string | null
  /**
   * `true` cuando alguien ya confirmó que el dinero de este pedido entró.
   *
   * Sale de `orders.payment_verified_at`, que tiene UN solo significado desde la
   * 0181 —«una persona vio el dinero»— y ahora TRES escritores: `validate_order`
   * al aprobar una captura de Yape, `advance_order` acción `accept` al cobrar
   * un recojo «ahora» en la caja (0224), y `confirm_delivery_payment` (0302)
   * cuando el negocio confirma el ingreso de un pago único con entrega.
   *
   * Gobierna dos cosas del mostrador: que el pie de entrega no vuelva a
   * preguntar «¿cómo pagó?» por algo ya cobrado, y que declarar un plantón NO
   * deje una falta en la cuenta de quien sí pagó.
   */
  yaCobrado: boolean
  /**
   * QUÉ ENTRÓ, cuando ya se sabe. `null` mientras nadie lo haya declarado.
   *
   * `yaCobrado` dice que el dinero está dentro; esto dice en qué forma. Son dos
   * preguntas distintas y hacían falta las dos: la consulta ya traía
   * `payment_real` (ver `ORDER_SELECT`) y `mapPaymentReal` existía justo al
   * lado, pero solo las usaba el historial. El tablero pintaba la intención del
   * cliente de principio a fin, así que un recojo cobrado por Yape decía
   * «Efectivo» toda la noche y solo cambiaba al caer en el historial —
   * contradiciendo, una pantalla después, lo que la cajera había declarado con
   * el dedo. Es el mismo fallo que el comentario de `mapPaymentReal` dice haber
   * arreglado: se arregló allí y no se propagó hasta aquí.
   */
  paymentReal: UiPayment | null
  /**
   * Pago único: se pulsó «Sí, me llegó» y se perdió la respuesta, así que no se
   * sabe si el servidor guardó la confirmación. Solo lo pone `withConfirmedPayment`
   * (nunca viene de la base). Mientras dure, ninguna superficie manda cobrar
   * (`cobroSuspendido`) y ninguna afirma que el pago entró: `yaCobrado` sigue en
   * false.
   */
  confirmacionIncierta?: boolean
  /**
   * Segundos que el pedido lleva encima del motorizado, o `null` fuera de
   * reparto.
   *
   * La columna "En reparto" lleva de rótulo "timer desde recogida" y no había
   * ningún timer: en `picked_up` el reloj de cocina se apaga —correcto, la
   * comida ya salió— y no empezaba ninguno. La cabecera prometía un dato que la
   * tarjeta no daba.
   *
   * Cuenta HACIA ARRIBA, como el de `motorizados`: con varios pedidos en la
   * calle, cuál lleva más tiempo rodando es lo que decide a quién llamar
   * primero cuando un cliente reclama.
   */
  deliverySec: number | null
  bufferMinutes: number | null
  pickupMinAgo: number | null
  driver: { name: string } | null
  paysWith: number | null
  cashChange: number | null
  walletPart: number | null
  cashPart: number | null
  requiresValidation: boolean
  validationReasonCode: string | null
  riskFlags: Record<string, unknown>
  extensionUsed: boolean
  extensionMin: number | null
  /** La cajera ya declaró la comida lista. Oculta el botón y el cronómetro. */
  readyEarly: boolean
  /**
   * ¿Está la comida hecha? Por la marca O POR EL ESTADO.
   *
   * `readyEarly` dice que la cajera pulsó el botón, no que la comida exista, y
   * son cosas distintas: en los `buffer_*` la comida está hecha por definición
   * del estado —`waiting_driver` significa hoy "lista y nadie la ha tomado",
   * ver `bufferPhase`— aunque nadie haya pulsado nada.
   *
   * Vive aquí y no en la tarjeta porque el detalle necesita el mismo hecho: con
   * la derivación duplicada, las dos pantallas ya se habían contradicho sobre el
   * mismo pedido (insignia "Lista · esperando moto" contra reloj "Demorado").
   */
  comidaLista: boolean
  /** `true` si "Marcar listo" tiene sentido: la comida puede seguir en cocina. */
  canMarkReady: boolean
  /**
   * `true` cuando la bolsa esta en el mostrador esperando al cliente, o sea
   * cuando tienen sentido las dos unicas acciones que cierran un recojo:
   * entregarlo (`handover`) o declarar que no vino (`pickup_no_show`).
   *
   * Se deriva del ESTADO y no de `method === 'pickup'`: un recojo en cocina
   * todavia no se puede entregar, y ensenar el boton ahi seria ofrecer una
   * accion que el servidor va a rechazar.
   */
  canHandOver: boolean
  /**
   * Cuando la cajera ABRIO el aviso de WhatsApp del recojo (`hh:mm`), o `null`.
   *
   * No dice que el cliente lo recibiera: `wa.me` se abre fuera del panel y desde
   * aqui no hay forma de saber si llego a pulsar enviar. La UI lo llama
   * «Avisado» por eso, y no «Recibido». Ver 0221.
   */
  pickupNotifiedAt: string | null
  proofStatus: string | null
  proofUrl: string | null
  proofAttempt: number
  createdAtFormatted: string | null
  closedAt: string | null
  cancelReason: string | null
  cancelReasonCode: string | null
  /** Testigo de version para editar (0190): el updated_at que la cajera tenia delante. */
  updatedAt: string
  /**
   * Las dos ventanas de 0190. El dinero se congela cuando el motorizado
   * llega al local -ahi ya le dieron el sencillo en mano- y el contacto
   * aguanta hasta que recoge.
   *
   * Se deriva aqui y no en el JSX para que las pantallas que lo necesitan no
   * puedan contradecirse, como ya paso con comidaLista. Es SOLO para pintar:
   * quien decide es la RPC.
   */
  canEdit: boolean
  canEditMoney: boolean
}

// Timeouts canónicos (DECISIONS.md §10). Configurables en app_settings.timers;
// para la Fase 1 los defaults coinciden.
//
// Los dos relojes del prepago son DISTINTOS y estuvieron compartiendo constante:
// el cliente tiene 15 min para pagar y subir la captura (`awaiting_payment`,
// `timers.paymentMinutes`, migración 0168) y la cajera 10 para revisarla
// (`validando`, `timers.prepayVerificationMinutes`). Con un solo valor, subir la
// ventana del cliente le pintaba a la cajera una cuenta de 15 min sobre un
// pedido que la base mata a los 10 (bloque 4 de `cancel_expired_prepay_orders`).
/**
 * Los cuatro plazos que decide `app_settings.timers`, en MINUTOS.
 *
 * Estaban aquí como constantes, y eso era una copia a mano de lo que decide la
 * base. Desde la 0174 los cuatro cron de cancelación leen esa misma fila, así
 * que ahora hay un solo número y tres pantallas que lo miran (la cajera, el
 * cliente y la propia base) en vez de tres números que casualmente coincidían.
 *
 * Importa porque el contador de la cajera no es decorativo: es lo que le dice
 * cuánto le queda para aceptar antes de que el pedido se cancele solo. Si el
 * panel contara 15 y la base cancelara a los 5, la cajera perdería pedidos
 * mirando un reloj que le sobraba tiempo.
 */
export interface OrderTimers {
  acceptanceMinutes: number
  validationMinutes: number
  paymentMinutes: number
  prepayVerificationMinutes: number
}

/** Los valores de `DECISIONS.md §10`, para cuando la consulta aún no volvió. */
export const DEFAULT_ORDER_TIMERS: OrderTimers = {
  acceptanceMinutes: 8,
  validationMinutes: 5,
  paymentMinutes: 15,
  prepayVerificationMinutes: 10,
}

/**
 * Formatea los segundos hasta/desde `estimated_ready_at` en `mm:ss` con signo.
 * - Signo negativo si ya pasó (`-02:45` = retraso de 2 min 45 seg).
 * - Sin signo si está a tiempo (`04:30` = 4 min 30 seg restantes).
 */
export function formatReadyDelta(sec: number): string {
  const absSec = Math.abs(Math.round(sec))
  const sign = sec < 0 ? '-' : ''
  if (absSec >= 3600) {
    const hours = Math.floor(absSec / 3600)
    const mins = Math.floor((absSec % 3600) / 60)
    return `${sign}${hours}h ${String(mins).padStart(2, '0')}m`
  }
  const min = Math.floor(absSec / 60)
  const remSec = absSec % 60
  return `${sign}${String(min).padStart(2, '0')}:${String(remSec).padStart(2, '0')}`
}

function minutesSince(iso: string | null, now: number): number {
  if (!iso) return 0
  return Math.max(0, Math.floor((now - Date.parse(iso)) / 60000))
}

function secondsUntil(iso: string | null, addSec: number, now: number): number {
  if (!iso) return addSec
  return Math.max(0, Math.round((Date.parse(iso) + addSec * 1000 - now) / 1000))
}

/**
 * Escalado de alarma para un pedido en `waiting_driver` sin motorizado.
 *
 * `waiting_driver` cambió de significado. Antes era el estado normal de
 * tránsito y un escalado suave tenía sentido. Ahora el flujo normal va
 * `preparing` → `heading_to_restaurant`, saltándoselo: si un pedido cae aquí
 * es que la comida está lista y nadie la ha tomado. Es la excepción, y a los
 * 5 minutos ya es demasiado tarde — por eso el rojo entra antes que antes.
 */
function bufferPhase(mins: number): UiState {
  if (mins < 2) return 'buffer_p1'
  if (mins < 4) return 'buffer_p2'
  return 'buffer_p3'
}

/**
 * Estados en los que el reloj de COCINA todavía significa algo.
 *
 * LOS `buffer_*` ESTÁN AQUÍ, Y ESO ERA EL BUG. Sin ellos, pulsar "Pedido listo"
 * en un pedido sin motorizado apagaba el cronómetro: `advance_order('ready')`
 * pasa el status a `waiting_driver` y, sin `driver_id`, `getUiState` lo
 * clasifica como `buffer_p1`. Ese estado no estaba en la lista, así que
 * `readySec` y `minutesLeft` se volvían `null` de golpe y la tarjeta se quedaba
 * sin reloj — justo la regresión que `DECISIONS §23` arregló y prohibió por
 * escrito ("`ready_early_used` NO debe usarse como guarda para ocultar el
 * temporizador"), reaparecida por otra puerta: no por la marca, sino por el
 * cambio de estado que la acompaña.
 *
 * Es además el caso NORMAL, no el raro: la comida suele estar antes de que un
 * motorizado tome el pedido. La cajera marcaba listo y perdía de vista el único
 * número que le dice cuánto lleva la comida en el mostrador enfriándose.
 *
 * `motorizados` nunca tuvo el fallo porque su reloj se apaga por un hecho del
 * dominio —`status === 'picked_up'`, o sea la comida ya salió— y no por una
 * lista de estados de UI que hay que acordarse de ampliar.
 *
 * `picked_up` NO está aquí a propósito: ahí el reloj de cocina dejó de
 * significar nada y empieza otro, el de reparto (`deliverySec`).
 */
const COOKING_CLOCK_STATES: ReadonlySet<UiState> = new Set<UiState>([
  'cooking',
  'buffer_p1',
  'buffer_p2',
  'buffer_p3',
  'heading',
  'waiting',
])

export function mapPayment(intent: string): UiPayment {
  if (intent === 'pending_yape') return 'pending_wallet'
  if (intent === 'prepaid' || intent === 'pending_cash' || intent === 'pending_mixed') return intent
  return 'pending_cash'
}

/**
 * LO QUE SE COBRÓ DE VERDAD, cuando ya se sabe. `null` mientras el pedido sigue
 * abierto — ahí lo único que hay es la intención, y `mapPayment` es la buena.
 *
 * POR QUÉ HACE FALTA. `payment_intent` es lo que el CLIENTE eligió al pedir;
 * `payment_real` es lo que ENTRÓ, y son distintos más a menudo de lo que
 * parece: el motorizado pregunta al entregar y la cajera pregunta en el
 * mostrador, precisamente porque en el último metro la gente cambia de idea.
 *
 * El historial pintaba la intención y lo llamaba «Pago». Con el recojo se
 * volvió indefendible: desde la 0224 la cajera DECLARA el cobro al aceptar, y
 * el historial le respondía «Efectivo» a cada recojo que ella hubiera cobrado
 * por Yape — contradiciendo, en la misma pantalla, algo que acababa de escribir
 * con el dedo.
 */
export function mapPaymentReal(real: string | null): UiPayment | null {
  if (real === 'paid_yape') return 'pending_wallet'
  if (real === 'paid_cash') return 'pending_cash'
  if (real === 'paid_mixed') return 'pending_mixed'
  if (real === 'paid_prepaid') return 'prepaid'
  // 'unpaid' y 'refunded' no son formas de pago: no tienen fila en
  // `PAYMENT_META` y decir cualquiera de las cuatro sería inventar. Que caiga
  // en la intención, que es lo que había antes de esto.
  return null
}

/**
 * EL MOSTRADOR NO COBRA «EN EFECTIVO»: COBRA LA CAJA.
 *
 * `pending_cash` se llama así por el delivery, donde el método SÍ se pacta al
 * pedir: el motorizado va a cobrar billetes y el cliente lo sabe. En un recojo
 * ese nombre es mentira. El checkout ni siquiera le ofrece elegir —la fila dice
 * «Pagas en el local · En la caja, efectivo o Yape/Plin», y por eso tampoco le
 * pregunta con qué billete paga—, así que EL MÉTODO NO EXISTE hasta que el
 * cliente está delante y decide. Quien lo sabe es la cajera, y lo declara al
 * aceptar (`payment_real`, 0224).
 *
 * La tarjeta afirmaba «Efectivo» igual, y medio segundo después la hoja de
 * cobro le preguntaba «¿con qué te pagó?»: la misma pantalla contradiciéndose.
 *
 * Y HAY UN SEGUNDO ESTADO, que es el que de verdad quema. Cobrado el pedido,
 * `buildMoney` seguía devolviendo `collect` porque solo miraba el intent, así
 * que la tarjeta ordenaba «Cobrar en efectivo» durante toda la cocción y en
 * `ready_for_pickup` — o sea justo cuando el cliente vuelve al mostrador a
 * recoger. Una orden de cobrar algo ya cobrado, en el peor momento posible.
 *
 * VIVE AQUÍ, Y NO EN CADA PANTALLA, porque ese es el fallo de fondo: la
 * pastilla de la tarjeta y la de la cabecera del detalle calculaban lo mismo
 * por su cuenta, y por eso podían decir cosas distintas del mismo pedido.
 */
export interface CobroEnCaja {
  /** Para la franja de la tarjeta, que tiene sitio y contesta QUÉ HACER. */
  label: string
  /**
   * Para la pastilla de la cabecera del detalle, que no tiene sitio y contesta
   * otra cosa: CON QUÉ, en una palabra.
   *
   * Se queda en el registro de sus vecinas —«Online», «Efectivo», «Billetera»,
   * «Prepago»—: son pastillas de 10px en fila, y una que diga «Cobrado en
   * efectivo» rompe la fila y encima repite lo que la franja ya dice mejor. Que
   * el dinero ya entró se lee en la tarjeta y en el pie del detalle, no aquí.
   */
  short: string
  icon: string
  /** El dinero YA entró: no es una orden, es un hecho. */
  cobrado: boolean
}

export function cobroEnCaja(order: {
  method: 'delivery' | 'pickup'
  payment: UiPayment
  yaCobrado: boolean
  paymentReal: UiPayment | null
}): CobroEnCaja | null {
  // El prepago no es cobro de mostrador: su dinero entró por otra vía y lo
  // sella `validate_order`. Su vocabulario ya lo resuelve `buildMoney`.
  if (order.method !== 'pickup' || order.payment === 'prepaid') return null

  if (!order.yaCobrado) {
    return { label: 'Cobra en caja', short: 'En caja', icon: 'point_of_sale', cobrado: false }
  }

  // Cobrado pero sin `payment_real` legible (`unpaid`, `refunded`): que diga lo
  // único que consta. Elegir «efectivo» por defecto es justo lo que convertiría
  // en billetes un Yape que nadie miró, y descuadraría el corte de la noche
  // contra un número inventado — el mismo motivo por el que la hoja de cobro no
  // trae ninguna de las dos respuestas premarcada.
  const comoEntro =
    order.paymentReal === 'pending_cash'
      ? ' en efectivo'
      : order.paymentReal === 'pending_wallet'
        ? ' por Yape/Plin'
        : ''
  return {
    label: `Cobrado${comoEntro}`,
    // Sin método legible la pastilla dice «Cobrado» y no una forma de pago:
    // es lo único que consta.
    short:
      order.paymentReal === 'pending_cash'
        ? 'Efectivo'
        : order.paymentReal === 'pending_wallet'
          ? 'Billetera'
          : 'Cobrado',
    icon: 'verified',
    cobrado: true,
  }
}

/**
 * Dónde está el pago único de un pedido con entrega (Yape o Plin directo al
 * negocio, sin pasar por la validación del prepago).
 *
 * Solo el negocio confirma que el dinero entró, con o sin captura; el
 * motorizado la ve y nunca la aprueba. Se calcula aquí y no en el JSX para que
 * la tarjeta y el servidor hablen del mismo momento: el servidor solo admite
 * confirmar o rechazar en los estados «aceptado».
 */
export type PagoUnicoStage =
  | 'antes_de_aceptar'
  | 'sin_captura'
  | 'captura_por_revisar'
  | 'captura_rechazada'
  | 'confirmado'
  /** Se pidió confirmar y no se sabe si el servidor lo guardó (se perdió la respuesta). */
  | 'confirmacion_incierta'
  /** Entregado: el motorizado cobró en la puerta (`paymentReal` dice cómo). */
  | 'cobrado_en_puerta'
  /** Terminal sin ingreso confirmado ni cobro real. */
  | 'cerrado'

export interface PagoUnicoView {
  stage: PagoUnicoStage
  canConfirm: boolean
  canReject: boolean
  /** El intento vigente de la captura (0 si no hay). Es el que se manda al rechazar. */
  attempt: number
}

const ESTADOS_ACEPTADOS: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  'confirmed',
  'preparing',
  'waiting_driver',
  'heading_to_restaurant',
  'waiting_at_restaurant',
  'picked_up',
])

/**
 * UNA SOLA FUENTE PARA «COBRA» Y «CONFIRMADO».
 *
 * En el pago único, «Sí, me llegó» puede tener ya la respuesta del servidor
 * (`'confirmed'`) mientras el tablero sigue con el pedido viejo
 * (`payment_verified_at` aún nulo). La tarjeta lo muestra como confirmado; sin
 * esto, el resto del detalle y la comanda seguirían leyendo `yaCobrado` en
 * false y dirían «cobra» a la vez. Con la respuesta confirmada, el pedido se lee
 * como cobrado en todas partes. Con la respuesta incierta, el pedido sale
 * marcado `confirmacionIncierta`: nadie lo da por cobrado y nadie manda cobrarlo.
 */
export function withConfirmedPayment<T extends Parameters<typeof pagoUnicoView>[0]>(
  order: T,
  outcome: 'confirmed' | 'uncertain' | undefined,
): T {
  if (outcome == null || order.yaCobrado || pagoUnicoView(order) == null) return order
  // Lo incierto (D-001): no se sabe si el servidor lo guardó. No es «cobrado»,
  // pero tampoco se puede seguir mandando cobrar: el detalle, la comanda y la
  // tarjeta del tablero suspenden la orden de cobro con `cobroSuspendido`.
  if (outcome === 'uncertain') return { ...order, confirmacionIncierta: true }
  return { ...order, yaCobrado: true }
}

/**
 * ¿Se calla toda orden de cobro de este pedido? Sí cuando el dinero ya entró y
 * también cuando la confirmación del pago único quedó incierta: ahí no se manda
 * cobrar (podría estar pagado) ni se afirma que está pagado (podría no estarlo).
 * Las superficies que dicen «cobrar» preguntan esto; las que dicen «pagado»
 * siguen preguntando `yaCobrado`.
 */
export function cobroSuspendido(order: {
  yaCobrado: boolean
  confirmacionIncierta?: boolean
}): boolean {
  return order.yaCobrado || order.confirmacionIncierta === true
}

export function pagoUnicoView(
  order: Pick<
    OrderVM,
    | 'method'
    | 'payment'
    | 'source'
    | 'status'
    | 'yaCobrado'
    | 'proofStatus'
    | 'proofUrl'
    | 'proofAttempt'
    | 'paymentReal'
  > &
    Partial<Pick<OrderVM, 'confirmacionIncierta'>>,
  opts?: { confirmUncertain?: boolean; confirmedByResponse?: boolean },
): PagoUnicoView | null {
  // El manual no tiene app del cliente: su flujo no se toca.
  if (
    order.method !== 'delivery' ||
    order.payment !== 'pending_wallet' ||
    order.source === 'manual'
  ) {
    return null
  }
  const attempt = order.proofAttempt ?? 0
  const sinAcciones = { canConfirm: false, canReject: false, attempt }

  // La respuesta del POST manda: el tablero puede no haberse refrescado aún.
  if (order.yaCobrado || opts?.confirmedByResponse) return { stage: 'confirmado', ...sinAcciones }
  if (order.status === 'delivered' || order.status === 'cancelled') {
    // El motorizado cobró en la puerta (el ingreso no pasó por el negocio).
    if (order.paymentReal != null) return { stage: 'cobrado_en_puerta', ...sinAcciones }
    return { stage: 'cerrado', ...sinAcciones }
  }
  if (!ESTADOS_ACEPTADOS.has(order.status)) return { stage: 'antes_de_aceptar', ...sinAcciones }

  const tieneCaptura = Boolean(order.proofUrl)
  const pendiente = tieneCaptura && order.proofStatus === 'pending'
  const stage: PagoUnicoStage =
    order.proofStatus === 'rejected'
      ? 'captura_rechazada'
      : pendiente
        ? 'captura_por_revisar'
        : 'sin_captura'
  // Resultado incierto de «Sí, me llegó»: no se afirma nada del cobro en puerta.
  if (opts?.confirmUncertain || order.confirmacionIncierta) {
    return { stage: 'confirmacion_incierta', canConfirm: true, canReject: false, attempt }
  }
  return { stage, canConfirm: true, canReject: pendiente && attempt >= 1, attempt }
}

/** Cómo se nombra, en una palabra con mayúscula, cada forma de pago real. */
const PAYMENT_CHANGE_LABEL: Record<UiPayment, string> = {
  pending_cash: 'Efectivo',
  pending_wallet: 'Billetera digital',
  pending_mixed: 'Pago mixto',
  prepaid: 'Prepago',
}

export interface PaymentChangeAlert {
  driverName: string
  /** El método al que cambió, ya en palabras («Billetera digital», etc.). */
  toLabel: string
}

/**
 * EL MOTORIZADO CAMBIÓ EL COBRO EN LA PUERTA, Y EL NEGOCIO SE ENTERABA TARDE.
 *
 * `cobroEnCaja`, arriba, ya resolvió esto para el recojo: la cajera declara el
 * cobro AL ACEPTAR, delante de la pantalla, así que no hace falta avisarle de
 * nada que ella misma acaba de teclear. El delivery es distinto — el que
 * declara el cobro es el motorizado, en la calle, sin que nadie en el
 * mostrador lo vea pasar. El incidente real: un cliente pidió pagando
 * efectivo, el motorizado cobró por Yape en la puerta, y el negocio no se
 * enteró hasta mirar el historial — donde, aparte, seguía saliendo la
 * intención original (ver el comentario de `mapPaymentReal`).
 *
 * SOLO DELIVERY, Y SOLO CUANDO DIFIERE. Un recojo pasa por `cobroEnCaja`, no
 * por aquí. Y si el motorizado eligió "Cambió el método" pero terminó
 * cobrando lo mismo que ya se había pactado, no hay nada que avisar: no
 * cambió nada de verdad, solo confirmó lo esperado por otro camino.
 */
export function paymentChangeAlert(order: {
  method: 'delivery' | 'pickup'
  payment: UiPayment
  paymentReal: UiPayment | null
  driver: { name: string } | null
}): PaymentChangeAlert | null {
  if (order.method !== 'delivery') return null
  if (order.paymentReal == null || order.paymentReal === order.payment) return null
  return {
    driverName: order.driver?.name ?? 'El motorizado',
    toLabel: PAYMENT_CHANGE_LABEL[order.paymentReal],
  }
}

/**
 * ¿ESTA TARJETA TIENE UN RELOJ QUE HAY QUE MOVER CADA SEGUNDO?
 *
 * El tablero no repinta a ciegas: un `setInterval` de 1 s solo empuja `now` si
 * alguna tarjeta lo necesita, porque en un pueblo con diez pedidos por noche la
 * pantalla se pasa la mayor parte del turno quieta y repintarla cada segundo
 * para nada es batería del aparato de la caja.
 *
 * VIVE AQUÍ, Y NO EN `chrome.tsx`, porque ese es el fallo que arregló:
 * `awaiting_customer` tenía reloj en la tarjeta y no estaba en la lista del
 * tick, así que el contador del mostrador se quedaba clavado en el segundo del
 * último repintado que provocara OTRO pedido — y si no quedaba ninguno vivo,
 * clavado del todo (visto en 00:08). Con la condición al lado de quien decide
 * el reloj, el test puede exigir que las dos digan lo mismo, que es lo que
 * `chrome.tsx` no podía comprobar de sí mismo.
 *
 * Es más ancha que «tiene reloj» a propósito: `pending_acceptance`,
 * `awaiting_payment` y `validando` entran por su cuenta atrás, que además
 * dispara la autoexpiración al llegar a 0.
 */
export function needsClockTick(order: Pick<OrderVM, 'status' | 'state'>): boolean {
  if (
    order.status === 'pending_acceptance' ||
    order.status === 'awaiting_payment' ||
    order.status === 'validando'
  ) {
    return true
  }
  switch (order.state) {
    case 'cooking':
    case 'heading':
    case 'waiting':
    case 'buffer_p1':
    case 'buffer_p2':
    case 'buffer_p3':
    case 'picked_up':
    // La bolsa en el mostrador: cuenta hacia arriba y es el reloj que MÁS
    // depende de ir corriendo. No mide lo que queda —un recojo no se
    // autocancela— sino lo que la bolsa lleva ahí, que es con lo que la cajera
    // decide si ya toca declarar el plantón. Congelado, dice que no toca.
    case 'awaiting_customer':
      return true
    default:
      return false
  }
}

/**
 * Columna del kanban para un estado. EXHAUSTIVO A PROPÓSITO.
 *
 * Era una cadena de `if` que acababa en `return 'entregados'` como cajón de
 * sastre: cualquier estado no contemplado —incluido uno NUEVO que alguien añada
 * al enum— aparecía en el historial, en silencio, como si el pedido estuviera
 * cerrado. Hoy los once valores de `order_status` están cubiertos, así que el
 * cajón nunca se usa; el problema es el día que dejen de ser once.
 *
 * Con el `switch` sobre `OrderStatus` y el `never` del final, ese día el fallo
 * llega donde tiene que llegar: `pnpm type-check` en rojo, antes de desplegar.
 */
export function getColumn(status: OrderStatus): OrderColumn {
  switch (status) {
    case 'pending_acceptance':
    case 'awaiting_payment':
    case 'validando':
      return 'nuevos'
    case 'confirmed':
    case 'preparing':
    case 'waiting_driver':
    case 'heading_to_restaurant':
    case 'waiting_at_restaurant':
      return 'cocina'
    // «En cocina» NO es la cocina literal: es TODO LO QUE SIGUE EN EL LOCAL.
    // Ahi viven ya `waiting_driver` («lista, esperando moto») y el motorizado
    // esperando en el mostrador. Una bolsa de recojo lista es exactamente eso —
    // hecha, dentro del local, esperando a quien se la lleve— y ademas es la
    // unica columna donde la cajera todavia tiene algo que hacer con ella.
    //
    // «En reparto» es lo contrario: lo que ya salio y ya no es cosa suya. Un
    // recojo ahi seria un pedido que reclama sus manos escondido en la columna
    // de lo que no las reclama.
    case 'ready_for_pickup':
      return 'cocina'
    case 'picked_up':
      return 'reparto'
    case 'delivered':
    case 'cancelled':
      return 'entregados'
    default: {
      // Si esto deja de compilar es que el enum creció y hay que decidir a qué
      // columna va el estado nuevo. No lo adivines aquí.
      const _exhaustivo: never = status
      return 'entregados'
    }
  }
}

/** Las cuatro pestañas del tablero en móvil. Espejo de `OrderColumn`. */
export type MobileTab = 'new' | 'cooking' | 'route' | 'today'

/**
 * La pestaña que se PINTA, que no siempre es la que está guardada.
 *
 * EL ESTADO MUERTO QUE ESTO MATA. La pestaña "Nuevos" arranca seleccionada y su
 * chip NO se dibuja cuando el contador está a cero (es deliberado: sin pedidos
 * nuevos no hay nada que ofrecer). Las dos cosas juntas dan una pantalla sin
 * salida: la lista dice "Sin pedidos nuevos · te avisaremos cuando lleguen", y
 * arriba las tres pestañas que sí se ven —cocina, reparto, entregados— aparecen
 * TODAS sin seleccionar, porque la seleccionada es una que no está.
 *
 * Y el camino más corto para llegar ahí es justo el peor: crear un pedido
 * manual. El `tab` vive en el componente de la vista, que está en la PÁGINA y
 * no en el layout, así que volver de `/nuevo` lo resetea a `'new'`. Pero el
 * pedido manual nace en `preparing` —lo teclea la cajera, no hay nada que
 * aceptar—, o sea que va a "En cocina" y deja "Nuevos" en cero. La cajera
 * mandaba el pedido y volvía a una pantalla que le decía que no había nada.
 *
 * Se resuelve en la derivación y no en la navegación a propósito: así cubre
 * también el otro camino, el de quedarse mirando "Nuevos" cuando el último
 * pedido nuevo pasa a cocina y el chip desaparece bajo los pies.
 *
 * El fallback es "cocina" porque es donde acaba de caer lo que se estaba
 * mirando —el pedido aceptado, el pedido recién creado—, no una pestaña
 * arbitraria. Y como solo se deriva, en cuanto entre un pedido nuevo de verdad
 * la pestaña guardada vuelve a mandar y la cajera lo ve sin tocar nada.
 */
export function resolveMobileTab(selected: MobileTab, newCount: number): MobileTab {
  return selected === 'new' && newCount === 0 ? 'cooking' : selected
}

/**
 * EL FILTRO DE CANAL DEL TABLERO ACTIVO.
 *
 * Es PURAMENTE VISUAL, y esa frase es la regla entera. La alarma, el banner y
 * el latido salen de `attentionState`, que se calcula en el shell sobre la
 * lista COMPLETA y no pasa por aquí. Si la cajera filtra «solo delivery» para
 * concentrarse, un recojo con su cliente de pie en el mostrador y su reloj de
 * autocancelación corriendo tiene que seguir sonando igual: el riesgo de
 * negocio no puede depender de qué pestaña esté abierta.
 *
 * Si alguien alguna vez pasa una lista ya filtrada a `attentionState`, esa
 * frase deja de ser cierta en silencio. No hay forma de que el tipo lo impida;
 * lo cubre `attention.test.ts`.
 */
export type ChannelFilter = 'all' | 'delivery' | 'pickup'

/**
 * El filtro que se APLICA, que no siempre es el guardado. Mismo problema y
 * misma forma que `resolveMobileTab`.
 *
 * Sin esto, la cajera filtra «Recojo», atiende el único que había, y se queda
 * mirando un tablero vacío con seis pedidos de delivery detrás — y el chip que
 * usaría para volver ya no se dibuja, porque los chips solo aparecen cuando hay
 * los dos canales. Se resuelve derivando y no navegando: en cuanto el canal
 * elegido se queda sin nada, el tablero vuelve a enseñarlo todo.
 */
export function resolveChannelFilter(
  selected: ChannelFilter,
  counts: { delivery: number; pickup: number },
): ChannelFilter {
  if (selected === 'pickup' && counts.pickup === 0) return 'all'
  if (selected === 'delivery' && counts.delivery === 0) return 'all'
  return selected
}

/** `true` si el pedido pasa el filtro de canal. */
export function matchesChannel(o: Pick<OrderVM, 'method'>, filter: ChannelFilter): boolean {
  return filter === 'all' || o.method === filter
}

/**
 * Los contadores de los chips, DERIVADOS DEL MISMO ARRAY QUE PINTA LA LISTA.
 *
 * `JMAXL98Z` fue exactamente este descuadre: el chip contaba sobre el array
 * completo mientras la lista pintaba un subconjunto ya filtrado, así que decían
 * cosas distintas de lo mismo. Corregido dos veces para Web/Manual; que esto
 * sea una función y no tres `filter().length` sueltos en el JSX es lo que
 * impide que vuelva a separarse.
 */
export function channelCounts(vms: readonly OrderVM[]): Record<ChannelFilter, number> {
  const pickup = vms.filter((v) => v.method === 'pickup').length
  return { all: vms.length, delivery: vms.length - pickup, pickup }
}

function getUiState(row: OrderRow, now: number): UiState {
  switch (row.status) {
    case 'pending_acceptance':
      return 'pending_acceptance'
    case 'awaiting_payment':
      return 'awaiting_payment'
    case 'validando':
      return 'validando'
    case 'confirmed':
    case 'preparing':
      return 'cooking'
    case 'waiting_driver': {
      if (row.driver_id) return 'heading'
      // Si la comida aún no está lista y el tiempo de cocina no ha vencido (countdown > 0),
      // el pedido se mantiene visualmente en 'cooking' sin escalar a buffer prematuro.
      const readyAtMs = row.estimated_ready_at ? Date.parse(row.estimated_ready_at) : null
      const isStillCooking = !row.ready_early_used && readyAtMs != null && readyAtMs > now
      if (isStillCooking) {
        return 'cooking'
      }
      return bufferPhase(minutesSince(row.waiting_driver_at ?? row.estimated_ready_at, now))
    }
    case 'heading_to_restaurant':
      return 'heading'
    case 'waiting_at_restaurant':
      return 'waiting'
    case 'ready_for_pickup':
      return 'awaiting_customer'
    case 'picked_up':
      return 'picked_up'
    case 'delivered':
      return 'delivered'
    case 'cancelled':
      return 'cancelled'
    default: {
      // ESTE `default` ERA PEOR QUE EL DE `getColumn`: caía en `'cancelled'`, o
      // sea que un estado desconocido se pintaba al cliente como un pedido
      // CANCELADO — tachado, en gris y con su motivo vacío. Ahora `cancelled`
      // es un caso explícito y lo desconocido no compila.
      const _exhaustivo: never = row.status
      return 'cancelled'
    }
  }
}

/**
 * Convierte una fila de `orders` en el view-model que consume la UI.
 *
 * `timers` es opcional para no obligar a las pantallas que no pintan contadores
 * (el historial, por ejemplo) a ir a buscarlos. Quien sí los pinta —el tablero
 * de la cajera— los pasa desde `useBusinessTimers`.
 */
export function toOrderVM(
  row: OrderRow,
  now: number = Date.now(),
  timers: OrderTimers = DEFAULT_ORDER_TIMERS,
): OrderVM {
  const state = getUiState(row, now)
  const source: UiSource = row.source === 'business_manual' ? 'manual' : 'web'
  const payment = mapPayment(row.payment_intent)
  const amount = Number(row.order_amount ?? 0)
  const deliveryFee = Number(row.delivery_fee ?? 0)

  const countdownSec =
    row.status === 'pending_acceptance'
      ? secondsUntil(
          row.pending_acceptance_at ?? row.created_at,
          timers.acceptanceMinutes * 60,
          now,
        )
      : row.status === 'awaiting_payment'
        ? secondsUntil(
            row.awaiting_payment_at ?? row.validating_at ?? row.created_at,
            timers.paymentMinutes * 60,
            now,
          )
        : row.status === 'validando'
          ? secondsUntil(
              row.validating_at ?? row.created_at,
              (row.payment_intent === 'prepaid'
                ? timers.prepayVerificationMinutes
                : timers.validationMinutes) * 60,
              now,
            )
          : 0

  // Minutos que faltan para que la comida esté lista.
  //
  // Se calcula también en `heading` y `waiting`, no solo en `cooking`: bajo el
  // diseño actual el motorizado toma el pedido con 10 minutos de cocción
  // restantes, así que el solapamiento "moto asignada + comida cocinándose" es
  // el caso normal de todos los pedidos, no una excepción. La cajera necesita
  // seguir viendo el reloj justo cuando el motorizado va en camino.
  //
  // En esos dos estados solo se muestra si la comida sigue cocinándose: si
  // `estimated_ready_at` ya pasó, o si se marcó listo antes de tiempo, no hay
  // nada que contar.
  const readyAtMs = row.estimated_ready_at ? Date.parse(row.estimated_ready_at) : null
  const minutesLeft = !COOKING_CLOCK_STATES.has(state)
    ? null
    : readyAtMs != null
      ? Math.max(0, Math.ceil((readyAtMs - now) / 60000))
      : state === 'cooking'
        ? (row.prep_time_minutes ?? null)
        : null

  const readySec =
    readyAtMs != null && COOKING_CLOCK_STATES.has(state)
      ? Math.round((readyAtMs - now) / 1000)
      : null

  // Segundos que el pedido lleva encima del motorizado. Ver `deliverySec`.
  const deliverySec =
    state === 'picked_up' && row.picked_up_at != null
      ? Math.round((now - Date.parse(row.picked_up_at)) / 1000)
      : null

  /**
   * Segundos que la bolsa lleva en el mostrador esperando al cliente.
   *
   * Cuenta HACIA ARRIBA y no hacia una fecha limite: no hay ninguna. Un recojo
   * NO se autocancela —la comida ya esta hecha y borrarla de la pantalla sin
   * que nadie mire seria perder el momento de decidir que hacer con ella—, asi
   * que el numero no es una cuenta atras sino la unica pista que tiene la
   * cajera para decidir cuando declarar el planton.
   */
  const waitingCustomerSec =
    state === 'awaiting_customer' && row.ready_for_pickup_at != null
      ? Math.round((now - Date.parse(row.ready_for_pickup_at)) / 1000)
      : null

  const extCount = row.prep_extension_count ?? 0

  return {
    rowId: row.id,
    id: row.short_id,
    source,
    payment,
    status: row.status,
    state,
    customer: row.customer_name,
    phone: row.customer_phone,
    /*
      `|| null` COMO SU VECINA DE ABAJO, y le faltaba.
      La API manda `''` cuando el campo no aplica —en un recojo no hay
      referencia— y una cadena vacía NO es lo mismo que ausente: pasa los
      guards de verdad. La ficha del tablero preguntaba `addressRef ?? address`
      y `??` da por buena la cadena vacía, así que pintaba un pin de dirección
      con nada al lado en TODO recojo web. `address` ya se normalizaba aquí
      justo por esto; que las dos lo hagan es lo que impide que la mitad de la
      pantalla crea que hay dato y la otra mitad no.
    */
    addressRef: row.delivery_reference?.trim() || null,
    // Ver arriba: en manual la columna es el relleno 'Pedido manual'.
    address: source === 'manual' ? null : row.delivery_address?.trim() || null,
    method: row.delivery_method === 'pickup' ? 'pickup' : 'delivery',
    total: amount + deliveryFee,
    amount,
    subtotal: amount,
    deliveryFee,
    countdownSec,
    prepMinutes: row.prep_time_minutes ?? null,
    minutesLeft,
    readySec,
    waitingCustomerSec,
    pickupTiming: row.pickup_timing,
    yaCobrado: row.payment_verified_at != null,
    paymentReal: mapPaymentReal(row.payment_real),
    deliverySec,
    bufferMinutes:
      state === 'buffer_p1' || state === 'buffer_p2' || state === 'buffer_p3'
        ? minutesSince(row.waiting_driver_at, now)
        : null,
    pickupMinAgo: state === 'picked_up' ? minutesSince(row.picked_up_at, now) : null,
    driver: row.driver?.full_name
      ? { name: row.driver.full_name }
      : row.driver_id
        ? { name: 'Motorizado' }
        : null,
    paysWith: row.client_pays_with != null ? Number(row.client_pays_with) : null,
    cashChange: row.change_to_give != null ? Number(row.change_to_give) : null,
    walletPart: row.yape_amount != null ? Number(row.yape_amount) : null,
    cashPart: row.cash_amount != null ? Number(row.cash_amount) : null,
    requiresValidation: Boolean(row.requires_validation),
    validationReasonCode: row.validation_reason_code,
    riskFlags: row.risk_flags ?? {},
    extensionUsed: extCount > 0,
    extensionMin: extCount > 0 ? extCount * 10 : null,
    readyEarly: Boolean(row.ready_early_used),
    comidaLista:
      Boolean(row.ready_early_used) ||
      state === 'buffer_p1' ||
      state === 'buffer_p2' ||
      state === 'buffer_p3',
    // Los mismos cuatro estados que acepta advance_order('ready'). En recojo
    // solo se llega desde `preparing`, pero la lista no hace falta acotarla: los
    // otros tres son estados de motorizado en los que un recojo no entra nunca.
    canMarkReady:
      !row.ready_early_used &&
      ['preparing', 'waiting_driver', 'heading_to_restaurant', 'waiting_at_restaurant'].includes(
        row.status,
      ),
    canHandOver: row.status === 'ready_for_pickup',
    pickupNotifiedAt: fmtTime(row.tracking_link_sent_at),
    proofStatus: row.payment_proof_status,
    proofUrl: row.comprobante_prepago_url,
    proofAttempt: row.proof_attempt ?? 0,
    createdAtFormatted: fmtTime(row.created_at),
    closedAt: fmtTime(row.delivered_at ?? row.cancelled_at),
    cancelReason: row.status === 'cancelled' ? row.cancel_note : null,
    cancelReasonCode: row.status === 'cancelled' ? row.cancel_reason : null,
    updatedAt: row.updated_at,
    canEdit: EDITABLE_STATES.has(row.status) && source === 'manual',
    canEditMoney:
      EDITABLE_STATES.has(row.status) &&
      source === 'manual' &&
      row.status !== 'waiting_at_restaurant',
  }
}

/** Prioridad de la columna "En cocina" (waiting > p3 > p2 > heading > p1 > cooking). */
export const COOKING_PRIORITY: Record<string, number> = {
  waiting: 0,
  buffer_p3: 1,
  buffer_p2: 2,
  heading: 3,
  buffer_p1: 4,
  cooking: 5,
}

function getUrgencyTier(o: OrderVM): number {
  // 1. Motorizado en puerta esperando entrega (acción física ahora)
  if (o.state === 'waiting') return 1

  // 2. buffer_p3 (15m+ sin moto)
  if (o.state === 'buffer_p3') return 2

  // 3. Cocina retrasada (readySec < 0 & !readyEarly)
  if (o.readySec != null && o.readySec < 0 && !o.readyEarly) return 3

  // 4. Comida lista esperando > queue_lead_minutes (readySec < 0 & readyEarly & abs > 600)
  if (o.readySec != null && o.readySec < 0 && o.readyEarly && Math.abs(o.readySec) > 600) return 4

  // 5. buffer_p2 O comida lista esperando <= queue_lead_minutes
  if (o.state === 'buffer_p2') return 5
  if (o.readySec != null && o.readySec < 0 && o.readyEarly && Math.abs(o.readySec) <= 600) return 5

  // 6. Cocinando a tiempo (heading, buffer_p1, cooking a tiempo)
  return 6
}

export function sortCooking(a: OrderVM, b: OrderVM): number {
  const tierA = getUrgencyTier(a)
  const tierB = getUrgencyTier(b)
  if (tierA !== tierB) return tierA - tierB

  const aSec = a.readySec ?? 99999
  const bSec = b.readySec ?? 99999
  return aSec - bSec
}

// ── Busy mode helpers ─────────────────────────────────────────────────────────
export function isBusinessPaused(until: string | null, now: number = Date.now()): boolean {
  if (!until) return false
  if (until === 'infinity') return true
  const t = Date.parse(until)
  return Number.isFinite(t) && t > now
}

export function pauseMinutesLeft(until: string | null, now: number = Date.now()): number | null {
  if (!until || until === 'infinity') return null
  const t = Date.parse(until)
  if (!Number.isFinite(t) || t <= now) return null
  return Math.max(1, Math.ceil((t - now) / 60000))
}
