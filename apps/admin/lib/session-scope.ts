/**
 * De qué administrador es la sesión vigente, sin tener que esperar a leerla. Lo alimenta `AuthGate`.
 *
 * Sirve para fijar QUIÉN empieza una acción antes de la primera espera (CAX-D-002): la sesión de Supabase se lee de
 * forma asíncrona y para entonces puede ser ya la de otra cuenta.
 */
let owner: string | null = null

export function bindSessionOwner(userId: string | null): void {
  owner = userId
}

export function sessionOwner(): string | null {
  return owner
}

/** La cuenta que empezó la acción ya no es la que tiene la sesión: no se envió nada en nombre de la otra. */
export class StaleSessionError extends Error {
  constructor() {
    super('La sesión cambió antes de enviar')
    this.name = 'StaleSessionError'
  }
}

/**
 * Para acciones de varios pasos (subir la foto y DESPUÉS registrarla). Se llama al empezar, y lo que devuelve, tras
 * cada espera y justo antes de la siguiente escritura: lanza si la sesión ya es de otra cuenta.
 */
export function pinSession(): () => void {
  const pinned = owner
  return () => {
    if (owner !== pinned) throw new StaleSessionError()
  }
}
