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
