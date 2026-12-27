import type { CartState } from '@/lib/cart'

/** Un envío: la bolsa que salió y el cuerpo exacto de la petición. */
export interface OrderSend {
  businessId: CartState['businessId']
  lines: CartState['lines']
  body: unknown
}

/**
 * Un pedido que se mandó y del que no se supo la respuesta: con qué clave, y cada envío que salió con ella. El cuerpo
 * hace falta entero: cada toque lleva otra lectura del GPS, y el servidor solo devuelve el pedido de esa clave a quien le
 * repite lo mismo.
 */
export interface OrderNote {
  key: string
  sends: OrderSend[]
}

/**
 * La nota sobrevive a recargar y a cambiar de cuenta: sin ella, el siguiente toque salía con otra clave y, si el primero
 * había llegado, eran dos pedidos. Es por cuenta.
 *
 * Dura media hora: alcanza para «se cortó la señal, recargué y volví a confirmar», y a quien pide otra vez más tarde no le
 * abre un pedido viejo. La clave vive siete días en el servidor (0250), así que nunca se pregunta por una ya olvidada.
 *
 * Va en `localStorage`, como la bolsa: si el navegador no lo deja usar, al recargar tampoco queda bolsa que reenviar.
 */
const DURA_MS = 30 * 60_000
const nombre = (account: string) => `tindivo-pedido-sin-respuesta-${account}`

export function readOrderNote(account: string | null): OrderNote | null {
  if (!account) return null
  try {
    const nota = JSON.parse(localStorage.getItem(nombre(account)) ?? 'null')
    const edad = Date.now() - nota?.at
    if (typeof nota?.key === 'string' && Array.isArray(nota.sends) && edad >= 0 && edad < DURA_MS) {
      return { key: nota.key, sends: nota.sends }
    }
  } catch {
    // Bloqueado o ilegible: vale lo que sepa esta pestaña.
  }
  return null
}

/** Se anota antes de enviar: la página se puede cerrar con la petición en camino. */
export function noteOrder(account: string | null, note: OrderNote): void {
  if (!account) return
  try {
    localStorage.setItem(nombre(account), JSON.stringify({ ...note, at: Date.now() }))
  } catch {
    // Ver arriba.
  }
}

/** Ya se sabe qué pasó con esa clave. La de otra pestaña no se toca. */
export function forgetOrder(account: string | null, key: string): void {
  if (readOrderNote(account)?.key !== key) return
  try {
    localStorage.removeItem(nombre(account ?? ''))
  } catch {
    // Ver arriba.
  }
}
