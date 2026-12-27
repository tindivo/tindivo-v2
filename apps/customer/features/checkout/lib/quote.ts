import type { DeliveryMethod, PickupTiming } from '@tindivo/contracts'
import type { AddressValue } from '@/components/address-fields'
import type { Address } from '@/features/checkout/types'
import type { CartLine } from '@/lib/cart'

/** Lo que se usa de `POST /customer/checkout/quote`. Los montos llegan en texto («47.00»). */
export interface CheckoutQuote {
  subtotal: string
  deliveryBand: string | null
  nominalDeliveryFee: string
  deliveryFee: string
  freeDelivery: { applies: boolean; reason: string | null }
  total: string
}

/** El punto de entrega: el mismo para calcular y para pedir. */
export function deliveryCoordinates(
  deliveryMethod: DeliveryMethod,
  selected: Address | undefined,
  manual: Pick<AddressValue, 'coords'>,
): { lat: number; lng: number } | undefined {
  if (deliveryMethod !== 'delivery') return undefined
  if (selected?.coordinates_lat != null) {
    return { lat: Number(selected.coordinates_lat), lng: Number(selected.coordinates_lng) }
  }
  return manual.coords ? { lat: manual.coords.lat, lng: manual.coords.lng } : undefined
}

/** Lo que decide el total. Dos peticiones iguales son el mismo pedido a ojos del precio. */
export function quoteRequest(input: {
  businessId: string | null
  deliveryMethod: DeliveryMethod
  coordinates: { lat: number; lng: number } | undefined
  pickupTiming: PickupTiming | null
  lines: CartLine[]
}) {
  return {
    businessId: input.businessId,
    deliveryMethod: input.deliveryMethod,
    coordinates: input.coordinates,
    pickupTiming: input.deliveryMethod === 'pickup' ? (input.pickupTiming ?? undefined) : undefined,
    items: input.lines.map((l) => ({
      menuItemId: l.itemId,
      quantity: l.quantity,
      modifiers: l.modifiers.map((m) => m.optionId),
    })),
  }
}
export type QuoteRequest = ReturnType<typeof quoteRequest>
