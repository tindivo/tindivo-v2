'use client'

/**
 * De QUIÉN es el estado local que sobrevive a un cambio de sesión sin recargar.
 *
 * Varias cosas viven fuera de React y fuera de la base: la confirmación del cobro en la puerta que ya se vio
 * (`orders/door-confirmations.ts`) y los avisos de entregas que el servidor negó (`discarded-deliveries.ts`). Son de
 * un motorizado y de una sesión: si sale y entra otro en el mismo teléfono, no pueden pasar al siguiente (D-005,
 * R1 de la versión final).
 *
 * - `owner`: el `user.id` de la sesión vigente, o `null` sin sesión.
 * - `epoch`: sube en cada cambio de dueño, también al salir y volver a entrar la misma cuenta. Una respuesta que
 *   salió con un `epoch` y vuelve con otro es de una sesión anterior y no se aplica.
 *
 * Lo alimenta `SessionScopeBinder` (layout raíz) con la sesión de Supabase.
 */

let owner: string | null = null
let epoch = 0
const listeners = new Set<() => void>()

export function bindSessionOwner(userId: string | null): void {
  if (userId === owner) return
  owner = userId
  epoch++
  for (const l of listeners) l()
}

export function sessionOwner(): string | null {
  return owner
}

export function sessionEpoch(): number {
  return epoch
}

export function subscribeSessionScope(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetSessionScopeForTests(): void {
  owner = null
  epoch++
  for (const l of listeners) l()
}
