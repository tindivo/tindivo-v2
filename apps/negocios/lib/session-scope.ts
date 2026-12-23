'use client'

/**
 * De QUIÉN es el estado local del panel que sobrevive a un cambio de sesión sin recargar.
 *
 * La memoria de «Sí, me llegó» (`features/pedidos/lib/payment-confirmation-memory.ts`) vive en el módulo, fuera de
 * React: cerrar sesión no la borraba, y la siguiente cajera en la misma tablet heredaba lo que respondió el servidor a
 * la anterior (D-005, R1 de la versión final).
 *
 * - `owner`: el `user.id` de la sesión vigente, o `null` sin sesión.
 * - `epoch`: sube en cada cambio de dueño y en cada cierre de sesión, también si la misma cuenta vuelve a entrar.
 *   Una respuesta que salió con un `epoch` y vuelve con otro es de una sesión anterior y no se aplica.
 *
 * Lo alimenta `DashboardChrome` con la sesión de Supabase, y `signOutDevice` lo cierra cuando la sesión quedó cerrada.
 * Una salida que falla no lo toca: es la misma sesión, y lo que sabía del pago sigue valiendo (CAX-D-001).
 */

let owner: string | null = null
let epoch = 0
const listeners = new Set<() => void>()

function emit() {
  for (const l of listeners) l()
}

export function bindSessionOwner(userId: string | null): void {
  if (userId === owner) return
  owner = userId
  epoch++
  emit()
}

/** Cierra la sesión vigente: lo que quede en vuelo ya no se aplica. */
export function endSession(): void {
  owner = null
  epoch++
  emit()
}

export function sessionOwner(): string | null {
  return owner
}

export function sessionEpoch(): number {
  return epoch
}

/** La cuenta que empezó la acción ya no es la que tiene la sesión: no se envió nada en nombre de la otra. */
export class StaleSessionError extends Error {
  constructor() {
    super('La sesión cambió antes de enviar')
    this.name = 'StaleSessionError'
  }
}

/**
 * Para acciones de varios pasos (subir la foto y DESPUÉS guardarla). Se llama al empezar, y lo que devuelve, tras cada
 * espera y justo antes de la siguiente escritura: lanza si la sesión ya es de otra cuenta (CAX-D-002).
 */
export function pinSession(): () => void {
  const pinned = owner
  return () => {
    if (owner !== pinned) throw new StaleSessionError()
  }
}

export function subscribeSessionScope(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
