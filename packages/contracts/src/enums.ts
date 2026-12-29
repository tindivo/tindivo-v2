import { z } from 'zod'

/**
 * Enums canónicos del dominio. Esta es la FUENTE ÚNICA de la verdad: los enums
 * de Postgres (migración Fase 1B) deben coincidir EXACTAMENTE con estos arrays,
 * y un test de drift lo verifica contra `database.types.ts` generado.
 *
 * Cada enum exporta: el array `as const` (para iterar / generar SQL), el schema
 * Zod (para validar en boundaries) y el tipo TS.
 */

// --- Roles ---
// 'support' queda FUERA del piloto (Documento Maestro §0); se añade post-piloto.
export const USER_ROLES = ['customer', 'business', 'driver', 'admin'] as const
export const UserRoleSchema = z.enum(USER_ROLES)
export type UserRole = z.infer<typeof UserRoleSchema>

// --- Pedido: estados internos del backend (granular) ---
export const ORDER_STATUSES = [
  'validando', // contraentrega cliente nuevo / con strike: la cajera lo revisa (timers.validationMinutes)
  'pending_acceptance', // negocio debe aceptar (5 min); en prepago valida comprobante (10 min)
  'awaiting_payment', // cliente paga y sube captura
  'confirmed', // negocio aceptó
  'preparing', // cocinando; prep_time fijado; +10 min máx 2 veces
  'waiting_driver', // listo para que un motorizado lo tome (panel plano en Fase 1)
  'heading_to_restaurant', // motorizado tomó el pedido, va al local
  'waiting_at_restaurant', // motorizado llegó al local ("He llegado")
  'picked_up', // motorizado recogió; declara banda (cerca/lejos)
  // La bolsa está hecha y esperando EN EL MOSTRADOR, sin motorizado de por
  // medio (0219/0220). No es `waiting_driver` —ese estado es literalmente lo
  // que pone el pedido en la cola de `apps/motorizados`— ni `picked_up`, que
  // significa que la comida ya salió del local en una moto.
  'ready_for_pickup',
  'delivered', // entregado (o recogido en el mostrador); snapshot de comisión + suma a balance_due
  'cancelled', // terminal alternativo
] as const
export const OrderStatusSchema = z.enum(ORDER_STATUSES)
export type OrderStatus = z.infer<typeof OrderStatusSchema>

/**
 * Estados en los que un pedido sigue vivo: no es terminal y todavía consume
 * atención del cliente, la cajera o el motorizado. Complemento exacto de
 * `delivered` y `cancelled`.
 *
 * Fuente única. La replicaban a mano el guard de `create_customer_order`, el
 * hook que bloquea el catálogo y la lista de "Mis pedidos"; las tres copias
 * omitían `awaiting_payment`, así que un prepago esperando pago no contaba
 * como activo en ninguna de ellas.
 *
 * El equivalente SQL vive en `create_customer_order`. Si cambias esta lista,
 * cambia también la migración correspondiente.
 */
export const ACTIVE_ORDER_STATUSES = [
  'validando',
  'pending_acceptance',
  'awaiting_payment',
  'confirmed',
  'preparing',
  'waiting_driver',
  'heading_to_restaurant',
  'waiting_at_restaurant',
  'picked_up',
  // Una bolsa esperando en el mostrador es un pedido ABIERTO: bloquea el
  // catálogo, sale en "Mis pedidos" y cuenta para el guard de pedido activo. Si
  // faltara aquí, quien no pasa a recoger podría seguir pidiendo al mismo
  // restaurante y acumular comida hecha que nadie va a llevarse.
  'ready_for_pickup',
] as const satisfies readonly OrderStatus[]
export type ActiveOrderStatus = (typeof ACTIVE_ORDER_STATUSES)[number]

/** `true` si el pedido sigue vivo (ni entregado ni cancelado). */
export function isActiveOrderStatus(status: string): status is ActiveOrderStatus {
  return (ACTIVE_ORDER_STATUSES as readonly string[]).includes(status)
}

// --- Pedido: pasos del tracking que ve el CLIENTE (proyección a 4 pasos + cancelado) ---
export const TRACKING_STEPS = [
  'received',
  'preparing',
  'ontheway',
  'delivered',
  'cancelled',
] as const
export const TrackingStepSchema = z.enum(TRACKING_STEPS)
export type TrackingStep = z.infer<typeof TrackingStepSchema>

// --- Método de entrega ---
export const DELIVERY_METHODS = ['delivery', 'pickup'] as const
export const DeliveryMethodSchema = z.enum(DELIVERY_METHODS)
export type DeliveryMethod = z.infer<typeof DeliveryMethodSchema>

/**
 * --- Recojo: cuándo pasa el cliente ---
 *
 * NO es un enum de Postgres y por eso no entra en `DOMAIN_ENUMS`: en la base es
 * un `text` con CHECK (`orders_pickup_timing_chk`, 0220). Se dejó como texto a
 * propósito — un enum de PG obliga a una migración aislada para añadirle un
 * valor (ver 0219), y este vocabulario es de producto, no de dominio profundo.
 *
 * El vocabulario vive en tres sitios y los tres tienen que decir lo mismo: aquí,
 * el CHECK de la columna, y el `case` de `create_customer_order`.
 */
export const PICKUP_TIMINGS = ['now', 'later'] as const
export const PickupTimingSchema = z.enum(PICKUP_TIMINGS)
export type PickupTiming = z.infer<typeof PickupTimingSchema>

// --- Origen del pedido ---
export const ORDER_SOURCES = ['customer_pwa', 'business_manual'] as const
export const OrderSourceSchema = z.enum(ORDER_SOURCES)
export type OrderSource = z.infer<typeof OrderSourceSchema>

// --- Pago: intención al momento del pedido ---
export const PAYMENT_INTENTS = ['prepaid', 'pending_yape', 'pending_cash', 'pending_mixed'] as const
export const PaymentIntentSchema = z.enum(PAYMENT_INTENTS)
export type PaymentIntent = z.infer<typeof PaymentIntentSchema>

// --- Comprobante de pago del pedido (0031: orders_payment_proof_status_chk) ---
export const PAYMENT_PROOF_STATUSES = ['pending', 'verified', 'rejected'] as const
export const PaymentProofStatusSchema = z.enum(PAYMENT_PROOF_STATUSES)
export type PaymentProofStatus = z.infer<typeof PaymentProofStatusSchema>

// --- Plazo que corre sobre un pedido del cliente (los cuatro de `cancel_expired_prepay_orders`) ---
// Los minutos de cada uno viven en `app_settings.timers`; aquí solo los nombres.
export const WAIT_KINDS = ['validation', 'acceptance', 'payment', 'proof_review'] as const
export type WaitKind = (typeof WAIT_KINDS)[number]

// --- Pago: estado real al entregar ---
export const PAYMENT_REALS = [
  'paid_prepaid',
  'paid_yape',
  'paid_cash',
  'paid_mixed',
  'unpaid',
  'refunded',
] as const
export const PaymentRealSchema = z.enum(PAYMENT_REALS)
export type PaymentReal = z.infer<typeof PaymentRealSchema>

// --- Billetera del QR de cobro del negocio (0184) ---
// El rótulo NO es cosmético: el cliente abre una app u otra según lo que diga.
export const PAYMENT_WALLETS = ['yape', 'plin'] as const
export const PaymentWalletSchema = z.enum(PAYMENT_WALLETS)
export type PaymentWallet = z.infer<typeof PaymentWalletSchema>

// --- Banda de distancia (Documento Maestro: 2 bandas, NO las 3 del spec) ---
export const DISTANCE_BANDS = ['near', 'far'] as const
export const DistanceBandSchema = z.enum(DISTANCE_BANDS)
export type DistanceBand = z.infer<typeof DistanceBandSchema>

// --- Capacidad primaria del negocio (derivada de 4 capacidades ortogonales) ---
export const BUSINESS_PRIMARY_CAPABILITIES = [
  'drivers_only',
  'catalog_pickup',
  'catalog_delivery',
  'catalog_full',
  'pickup_local',
  'catalog_only',
] as const
export const BusinessPrimaryCapabilitySchema = z.enum(BUSINESS_PRIMARY_CAPABILITIES)
export type BusinessPrimaryCapability = z.infer<typeof BusinessPrimaryCapabilitySchema>

// --- Liquidación semanal de comisiones ---
export const SETTLEMENT_STATUSES = ['pending', 'paid', 'overdue', 'cancelled'] as const
export const SettlementStatusSchema = z.enum(SETTLEMENT_STATUSES)
export type SettlementStatus = z.infer<typeof SettlementStatusSchema>

// --- Liquidación diaria de efectivo ---
export const CASH_SETTLEMENT_STATUSES = [
  'pending',
  'pending_confirmation',
  'confirmed',
  'disputed',
  'resolved',
  'auto_assumed_confirmed',
] as const
export const CashSettlementStatusSchema = z.enum(CASH_SETTLEMENT_STATUSES)
export type CashSettlementStatus = z.infer<typeof CashSettlementStatusSchema>

// --- Bandeja del admin: 7 tipos de reporte ---
export const REPORT_TYPES = [
  'no_show', // 1
  'rejected_proof_disputed', // 2
  'cash_difference', // 3
  'restaurant_fake', // 4
  'strike_reactivation', // 5
  'advance_dispute', // 6
  'prepay_refund_review', // 7 — prepago cancelado con dinero pagado, revisar devolución
] as const
export const ReportTypeSchema = z.enum(REPORT_TYPES)
export type ReportType = z.infer<typeof ReportTypeSchema>

export const REPORT_STATUSES = ['open', 'resolved', 'dismissed'] as const
export const ReportStatusSchema = z.enum(REPORT_STATUSES)
export type ReportStatus = z.infer<typeof ReportStatusSchema>

// --- Razones de cancelación ---
export const CANCEL_REASONS = [
  'pending_acceptance_timeout', // negocio no aceptó en 5 min
  'validation_timeout', // cajera no validó al cliente nuevo/strike en 5 min
  'prepay_timeout', // cliente no subió comprobante en 15 min
  'business_cancelled',
  'admin_cancelled',
  'customer_cancelled', // solo antes de la aceptación o dentro de 2 min
  'no_show', // motorizado reportó que el cliente no se presentó (genera strike)
  'proof_rejected_final', // segundo rechazo de comprobante prepago
] as const
export const CancelReasonSchema = z.enum(CANCEL_REASONS)
export type CancelReason = z.infer<typeof CancelReasonSchema>

// --- Detalle granular de razón de cancelación manual de negocio ---
export const CANCEL_REASON_DETAILS = [
  'out_of_stock',
  'closed',
  'out_of_zone',
  'no_answer',
  'customer_request',
  'duplicate',
  'no_change',
  'other',
] as const
export const CancelReasonDetailSchema = z.enum(CANCEL_REASON_DETAILS)
export type CancelReasonDetail = z.infer<typeof CancelReasonDetailSchema>

// --- Teléfonos de prueba bloqueados (Blacklist canónica) ---
export const BLACKLISTED_PHONES = [
  '999999999',
  '987654321',
  '912345678',
  '955555555',
  '900000000',
  '911111111',
  '123456789',
] as const
export const BlacklistedPhoneSchema = z.enum(BLACKLISTED_PHONES)
export type BlacklistedPhone = z.infer<typeof BlacklistedPhoneSchema>

// --- Vehículo del motorizado ---
export const VEHICLE_TYPES = ['moto', 'bici', 'pie', 'auto'] as const
export const VehicleTypeSchema = z.enum(VEHICLE_TYPES)
export type VehicleType = z.infer<typeof VehicleTypeSchema>

// --- Categoría de landmark del mapa (0208) ---
export const MAP_LANDMARK_CATEGORIES = [
  'salud',
  // 0246. Las boticas salen de `salud`, que queda para lo público (posta,
  // Essalud); va junto a `salud` en el desplegable.
  'farmacia',
  'mercado',
  'educacion',
  'religioso',
  'deporte',
  'recreacion',
  'gobierno',
  // 0214. Van ANTES de `otro` porque este orden es el del desplegable del panel
  // (`landmarks-sheet.tsx` recorre este array tal cual) y la bolsa de descarte
  // tiene que quedarse la última.
  'restaurante',
  'hotel',
  // 0246. Los negocios que caían en `otro` (librería, grifo, pastelería…).
  'comercio',
  'otro',
] as const
export const MapLandmarkCategorySchema = z.enum(MAP_LANDMARK_CATEGORIES)
export type MapLandmarkCategory = z.infer<typeof MapLandmarkCategorySchema>

// Los enums del fondo de contingencia se eliminaron en la migración 0123 junto
// con la tabla y sus tres RPC. Ver Docs/spec/spec-0123-eliminar-contingencia.md (en git: b98e5e5).

// --- Tindivo Entregas (`courier`): estado de la solicitud de recojo ---
// Tabla propia `courier_orders`, no `orders` — la máquina de estados es
// deliberadamente distinta (Docs/Encargos/03-plan-tecnico.md §1.2, en git: fd44b16).
export const COURIER_STATUSES = [
  'requested', // el cliente pidió; nadie lo tomó todavía
  'accepted', // un motorizado lo aceptó
  'heading_to_pickup', // el motorizado va camino al punto A
  'at_pickup', // el motorizado llegó al punto A
  'picked_up', // recogió el artículo (cobró el transporte si `payer` = 'origin')
  'heading_to_dropoff', // va camino al punto B
  'delivered', // entregado (cobró el transporte si `payer` = 'destination'); terminal
  'cancelled', // terminal alternativo
] as const
export const CourierStatusSchema = z.enum(COURIER_STATUSES)
export type CourierStatus = z.infer<typeof CourierStatusSchema>

// --- Tindivo Entregas: quién paga el transporte ---
// 'origin' = quien entrega, al recoger · 'destination' = quien recibe, al
// entregar (preseleccionado — spec v1 §8.1, 2026-09-22).
export const COURIER_PAYERS = ['origin', 'destination'] as const
export const CourierPayerSchema = z.enum(COURIER_PAYERS)
export type CourierPayer = z.infer<typeof CourierPayerSchema>

// --- Tindivo Entregas: razón de cancelación ---
export const COURIER_CANCEL_REASONS = [
  'no_driver', // nadie aceptó dentro de `timers.courierAcceptMinutes`
  'driver_rejected',
  'not_ready', // el motorizado esperó `timers.courierWaitMinutes` y no estaba listo
  'transport_unpaid',
  'customer_cancelled',
  'unreachable',
  'other',
] as const
export const CourierCancelReasonSchema = z.enum(COURIER_CANCEL_REASONS)
export type CourierCancelReason = z.infer<typeof CourierCancelReasonSchema>

// --- Directorio de negocios (catálogo de Tindivo Entregas): categoría ---
// Lista fija a propósito (spec v1 §4): una categoría libre se vuelve
// inconsistente con el tiempo, y esto lo carga una sola persona a mano.
export const DIRECTORY_BUSINESS_CATEGORIES = [
  'chicken_grill', // pollo / parrilla
  'chifa',
  'pizza_burgers', // pizza y hamburguesas
  'snacks', // snacks y comida rápida
  'desserts', // postres y helados
  'drinks_liquor', // bebidas y licores
  'pharmacy',
  'bodega', // minimarket / bodega
  'other',
] as const
export const DirectoryBusinessCategorySchema = z.enum(DIRECTORY_BUSINESS_CATEGORIES)
export type DirectoryBusinessCategory = z.infer<typeof DirectoryBusinessCategorySchema>

// --- Transferencia entre motorizados (modelado; UI fuera de Fase 1) ---
export const TRANSFER_REQUEST_STATUSES = [
  'pending',
  'accepted',
  'rejected',
  'expired',
  'invalidated',
] as const
export const TransferRequestStatusSchema = z.enum(TRANSFER_REQUEST_STATUSES)
export type TransferRequestStatus = z.infer<typeof TransferRequestStatusSchema>

// --- Repetir un pedido (D-51): qué cambió respecto del pedido original. No es un enum de la base. ---
export const REORDER_CHANGE_KINDS = [
  'item_removed', // el plato ya no existe en el menú del negocio
  'item_unavailable', // existe, pero no se puede pedir ahora (agotado o fuera de su franja)
  'price_changed', // entra en la bolsa con otro precio unitario
  'choose_again', // sus opciones no se pueden rearmar sin adivinar: el cliente las vuelve a elegir
] as const
export type ReorderChangeKind = (typeof REORDER_CHANGE_KINDS)[number]

/** Registro central de enums (para el test de drift contra el esquema de DB). */
export const DOMAIN_ENUMS = {
  user_role: USER_ROLES,
  order_status: ORDER_STATUSES,
  delivery_method: DELIVERY_METHODS,
  order_source: ORDER_SOURCES,
  payment_intent: PAYMENT_INTENTS,
  payment_real: PAYMENT_REALS,
  distance_band: DISTANCE_BANDS,
  business_primary_capability: BUSINESS_PRIMARY_CAPABILITIES,
  settlement_status: SETTLEMENT_STATUSES,
  cash_settlement_status: CASH_SETTLEMENT_STATUSES,
  report_type: REPORT_TYPES,
  report_status: REPORT_STATUSES,
  cancel_reason: CANCEL_REASONS,
  cancel_reason_detail: CANCEL_REASON_DETAILS,
  vehicle_type: VEHICLE_TYPES,
  transfer_request_status: TRANSFER_REQUEST_STATUSES,
  map_landmark_category: MAP_LANDMARK_CATEGORIES,
  courier_status: COURIER_STATUSES,
  courier_payer: COURIER_PAYERS,
  courier_cancel_reason: COURIER_CANCEL_REASONS,
  directory_business_category: DIRECTORY_BUSINESS_CATEGORIES,
} as const
