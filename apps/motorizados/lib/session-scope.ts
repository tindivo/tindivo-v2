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
 * - `account`: sube cada vez que la cuenta que había DEJA de estar (A→B directamente, o A→sin sesión). No sube en el
 *   primer `null`→A del arranque: lo que se pidió antes de saber el dueño ya salió con la sesión de A. Es la llave de
 *   lo que es de una cuenta y no de una sesión concreta: los stores de módulo (`subscribeAccountChange`) y el
 *   subárbol de la app (`SessionBoundary`, que se remonta entero con cada cuenta).
 *
 * Lo alimenta `SessionScopeBinder` (layout raíz) con la sesión de Supabase.
 */

let owner: string | null = null
let epoch = 0
let account = 0
const listeners = new Set<() => void>()

export function bindSessionOwner(userId: string | null): void {
  if (userId === owner) return
  const previous = owner
  owner = userId
  epoch++
  if (previous != null) account++
  for (const l of listeners) l()
}

/** Cuántas veces dejó de estar la cuenta que había. Ver `account` arriba. */
export function sessionAccount(): number {
  return account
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

/**
 * EL ÚNICO MECANISMO con que un store de módulo suelta lo de la cuenta anterior (D-005, R3 de Codex). Se llama
 * cuando cambia `account`, de forma síncrona y antes de que React vuelva a pintar: quien se suscribe vacía su
 * snapshot, olvida sus lecturas en vuelo y, si alguien lo sigue leyendo, vuelve a cargar para la cuenta nueva.
 */
export function subscribeAccountChange(listener: () => void): () => void {
  let seen = account
  return subscribeSessionScope(() => {
    if (account === seen) return
    seen = account
    listener()
  })
}

export function resetSessionScopeForTests(): void {
  owner = null
  epoch++
  account++
  for (const l of listeners) l()
}
