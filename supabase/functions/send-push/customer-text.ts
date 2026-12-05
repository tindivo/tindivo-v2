// Textos de avisos al cliente de `OrderStatusChanged` que no dependen de la base. Puros y sin imports de
// Deno, para probarlos desde vitest (apps/api/lib/__tests__/send-push-customer-text.test.ts).

export type CustomerText = { title: string; body: string }

/**
 * `take`: un motorizado tomó el pedido (solo delivery; `advance_order` rechaza `take` en un recojo y fuera de
 * `preparing`/`waiting_driver`, o sea siempre después de aceptar y, en prepago, de pagar).
 *
 * Sin `req`: es una buena noticia, no algo que el cliente tenga que hacer. Sin ETA, por lo mismo que en
 * `pickup`: el reloj lo lleva la pantalla. Solo el nombre de pila, como los demás avisos del motorizado.
 */
export function courierAssignedText(driverFirstName: string, bizName: string): CustomerText {
  const quien = driverFirstName.trim()
  return {
    title: quien ? `${quien} va por tu pedido` : 'Un motorizado va por tu pedido',
    body: `Lo recoge en ${bizName} y te lo lleva`,
  }
}

/** `ready` de un recojo: ya puede pasar por el local. */
export function pickupReadyText(bizName: string): CustomerText {
  return { title: 'Tu pedido está listo', body: `Pásalo a recoger en ${bizName}` }
}

export type CustomerNote = CustomerText & { tag: string; url: string; req: boolean }

/**
 * La nota entera del aviso de `take` al cliente, o `null` si al despachar el pedido ya no tiene motorizado.
 *
 * `driver_id` se lee al DESPACHAR, no al ocurrir el evento: si el motorizado soltó el pedido antes de que saliera el
 * outbox, decirle al cliente «Un motorizado va por tu pedido» sería falso. «Un motorizado…» queda solo para el que
 * existe pero no tiene `full_name`. Tag = evento + acción + sid (invariante 5), el mismo que `tagOf` de index.ts.
 */
export function courierAssignedNote(args: {
  sid: string
  driverId: unknown
  driverFirstName: string
  bizName: string
}): CustomerNote | null {
  if (typeof args.driverId !== 'string' || !args.driverId) return null
  return {
    ...courierAssignedText(args.driverFirstName, args.bizName),
    tag: `OrderStatusChanged-take-${args.sid}`,
    url: `/pedido/${args.sid}`,
    req: false,
  }
}
