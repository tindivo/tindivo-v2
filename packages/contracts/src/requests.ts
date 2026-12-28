import { z } from 'zod'
import { CART_MAX_LINES, CART_MAX_MODIFIERS, CART_MAX_NOTE_LENGTH, CART_MAX_QUANTITY } from './cart'
import { DeliveryMethodSchema, PaymentIntentSchema, PickupTimingSchema } from './enums'
import { isCustomerPaymentAllowed } from './payment-rules'
import {
  ADDRESS_LINE_MIN,
  ADDRESS_REFERENCE_API_MIN,
  AddressLineSchema,
  AddressReferenceSchema,
  CoordinatesSchema,
  PhonePeSchema,
  UuidSchema,
} from './primitives'

/** Línea del carrito al crear un pedido. */
export const CreateOrderItemSchema = z.object({
  menuItemId: UuidSchema,
  quantity: z.number().int().min(1).max(CART_MAX_QUANTITY),
  note: z.string().max(CART_MAX_NOTE_LENGTH).optional(),
  /** Ids de opciones de modificadores elegidas (el servidor revalida y precia). */
  modifiers: z.array(UuidSchema).max(CART_MAX_MODIFIERS).optional(),
})
export type CreateOrderItem = z.infer<typeof CreateOrderItemSchema>

export const CustomerGpsValidationMethodSchema = z.enum([
  'gps_high_accuracy',
  'gps_low_accuracy',
  'manual_skip_prepaid',
  'failed',
])
export type CustomerGpsValidationMethod = z.infer<typeof CustomerGpsValidationMethodSchema>

export const CustomerGpsValidationSchema = z.object({
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  accuracyM: z.number().nonnegative().max(100_000).optional(),
  distanceToCenterKm: z.number().nonnegative().max(50_000).optional(),
  method: CustomerGpsValidationMethodSchema,
})
export type CustomerGpsValidation = z.infer<typeof CustomerGpsValidationSchema>

/**
 * Cuerpo de POST /api/v1/customer/orders. El servidor recalcula montos desde los
 * precios snapshot del menú (no confía en el cliente) y valida el umbral de prepago.
 */
export const CreateOrderRequestSchema = z
  .object({
    businessId: UuidSchema,
    deliveryMethod: DeliveryMethodSchema,
    paymentIntent: PaymentIntentSchema,
    customerName: z.string().trim().min(1).max(120),
    customerPhone: PhonePeSchema.meta({
      description:
        'Se acepta por compatibilidad; el servidor lo ignora y usa el teléfono verificado del perfil.',
    }),
    deliveryAddress: AddressLineSchema.optional(),
    deliveryReference: AddressReferenceSchema.optional(),
    coordinates: CoordinatesSchema.optional(),
    gpsValidation: CustomerGpsValidationSchema.optional(),
    /** Cash on delivery: bill the customer pays with (server validates >= total). */
    cashPayingWith: z.number().positive().max(1000).optional(),
    /**
     * Optional free-text note for the DRIVER — "ring the bell twice", "blue
     * gate", "there is a dog". Lands in `orders.customer_notes`, which the
     * driver app already renders on the assigned-order screen.
     *
     * The 200-char cap is mirrored by `create_customer_order` (0199): this one
     * gives the customer a clean 422 instead of a silent trim, but the function
     * has the last word — a caller could skip this schema, and the column is
     * unbounded `text`.
     */
    customerNotes: z.string().trim().max(200).optional(),
    /**
     * How good the DELIVERY point is, snapshotted onto the order (0207).
     *
     * NOT the same as `gpsValidation`. That one is the anti-fraud reading of
     * where the customer was STANDING when ordering; this describes the point
     * the driver is being sent to. A customer can order from work with a
     * perfect fix and send the order to a house whose pin was dropped by hand.
     *
     * Both meanings of absent are the ones from 0202, and the driver screen
     * shows them apart:
     *   · `confirmedAt` missing -> nobody ever chose that point; go by the
     *     written reference.
     *   · `confirmedAt` present, `accuracyM` missing -> a person placed it on
     *     the map. There is no measurement because there was no sensor.
     *
     * A bogus accuracy never blocks an order: `create_customer_order` turns 0,
     * negative or null into NULL before the column's CHECK can see it. Metadata
     * must not stop a sale.
     */
    deliveryPointAccuracyM: z.number().int().positive().max(100_000).optional(),
    deliveryPointConfirmedAt: z.string().datetime({ offset: true }).optional(),
    /**
     * CUÁNDO pasa el cliente por su recojo. Obligatorio en pickup (lo fuerza el
     * `.refine` de abajo), prohibido en delivery.
     *
     * Es una PREGUNTA, no una inferencia. Da lo mismo si llegó por el QR del
     * mostrador o buscando el restaurante en Google desde su casa: los dos
     * casos son indistinguibles por origen, y un enlace se fotografía y se
     * comparte. Solo la respuesta del cliente vale, y solo porque después la
     * comprueba una persona.
     *
     * Lo que cambia detrás:
     *   · 'now'   -> el cliente dice estar en el mostrador. La cajera lo
     *               verifica MIRÁNDOLO antes de aceptar, así que el pedido no
     *               pasa por `validando` (no se llama por teléfono a quien está
     *               delante) y no se le exige GPS. Nadie cocina hasta ese sí.
     *   · 'later' -> la comida se hace sin nadie delante Y sin caja a la que
     *               cobrarle, así que va PREPAGADO y punto (ver
     *               `customerPaymentIntents`). El antifraude de contraentrega
     *               —GPS, `customer_contraentrega_decision`, `validando` con
     *               llamada— no llega a aplicarse aquí: protege comida fiada, y
     *               en este camino ya no se fía ninguna.
     */
    pickupTiming: PickupTimingSchema.optional(),
    /**
     * El total que el cliente vio y confirmó: `total` de la última cotización, tal cual (D-39). Es una condición, no un
     * precio: lo pone siempre el servidor, y si no le sale el mismo no crea nada (0316).
     */
    expectedTotal: z
      .string()
      .regex(/^\d{1,8}\.\d{2}$/)
      .optional()
      .meta({
        description:
          'El `total` de la última cotización, tal cual, p. ej. `"32.50"`. Si el total de ahora es otro, más alto o más ' +
          'bajo, responde 409 `conflict` con `reason: total_changed` y no crea nada: hay que cotizar y confirmar otra ' +
          'vez, y vale la misma `Idempotency-Key`. Sin este campo el pedido se crea con el total de ahora. No cuenta ' +
          'para decidir si una clave repetida trae el mismo pedido.',
      }),
    items: z.array(CreateOrderItemSchema).min(1).max(CART_MAX_LINES),
  })
  .refine((d) => d.deliveryMethod === 'pickup' || d.pickupTiming === undefined, {
    message: 'pickupTiming solo aplica a pedidos de recojo',
    path: ['pickupTiming'],
  })
  .refine((d) => d.deliveryMethod !== 'pickup' || d.pickupTiming !== undefined, {
    // El servidor tiene su propio default ('later', el lado caro), pero el
    // canal del cliente NO se apoya en él: si el checkout deja de mandar la
    // respuesta, eso es un bug del checkout y conviene que estalle aquí con un
    // 422 legible, no que se convierta en silencio en el camino más estricto y
    // el cliente vea una llamada que nadie le prometió.
    message: 'Falta indicar cuándo recoges el pedido',
    path: ['pickupTiming'],
  })
  /*
    EL PAGO TIENE QUE CUADRAR CON EL MÉTODO. La regla entera y sus porqués viven
    en `customerPaymentIntents`; aquí solo se aplica.

    Va DESPUÉS de los dos refines de `pickupTiming` a propósito: si falta la
    respuesta del recojo, el mensaje útil es ese, no uno sobre el pago que
    depende de ella. Zod corre los `.refine` en orden y acumula, así que un
    recojo sin timing y con Yape saca las dos faltas; la primera es la que la
    pantalla lleva al cliente.
  */
  .refine(
    (d) =>
      d.deliveryMethod !== 'pickup' ||
      isCustomerPaymentAllowed(d.paymentIntent, d.deliveryMethod, d.pickupTiming ?? null),
    { message: 'Un recojo se paga por adelantado', path: ['paymentIntent'] },
  )
  .refine(
    (d) =>
      d.deliveryMethod === 'pickup' ||
      isCustomerPaymentAllowed(d.paymentIntent, d.deliveryMethod, null),
    {
      message: 'Esa forma de pago no está disponible para este tipo de pedido',
      path: ['paymentIntent'],
    },
  )
  .refine(
    (d) =>
      d.deliveryMethod === 'pickup' || (d.deliveryAddress?.trim().length ?? 0) >= ADDRESS_LINE_MIN,
    {
      message: `La dirección es obligatoria para delivery (mínimo ${ADDRESS_LINE_MIN} caracteres)`,
      path: ['deliveryAddress'],
    },
  )
  .refine(
    (d) =>
      d.deliveryMethod === 'pickup' ||
      (d.deliveryReference?.trim().length ?? 0) >= ADDRESS_REFERENCE_API_MIN,
    {
      message: `La referencia es obligatoria para delivery (mínimo ${ADDRESS_REFERENCE_API_MIN} caracteres)`,
      path: ['deliveryReference'],
    },
  )
export type CreateOrderRequest = z.infer<typeof CreateOrderRequestSchema>
