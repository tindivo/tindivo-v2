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

/**
 * Con qué `epoch` salió la lectura que trajo un objeto (el `order` de un detalle). Lo usa quien apunta en un almacén
 * compartido lo que ese objeto dice (`door-confirmations`): se apunta con la época de la lectura, no con la vigente,
 * para que un detalle leído con A que llega a una vista montada con B no cuente como visto por B.
 */
const readEpochs = new WeakMap<object, number>()

export function markReadEpoch<T extends object>(value: T, atEpoch: number): T {
  // Una respuesta sin el objeto esperado no rompe la lectura: simplemente no queda apuntada.
  if (typeof value === 'object' && value !== null) readEpochs.set(value, atEpoch)
  return value
}

export function readEpochOf(value: object): number | undefined {
  return readEpochs.get(value)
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
